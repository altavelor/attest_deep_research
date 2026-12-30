// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { DEFAULT_SETTINGS } from "@adapters/settings";
import { McpServersSection } from "@apps/obsidian/ui/settings/mcp";
import { MCP_LAUNCH_VALUE_CHARS } from "@apps/obsidian/ui/settings/mcp/mcpLaunchNotice";
import { McpServersController, type McpServersControllerOptions } from "@apps/obsidian/ui/chat/mcp";
import { ObsidianMcpLaunchTrust } from "@apps/obsidian/mcpLaunchTrust";
import { confirmMcpLaunch, mcpLaunchConfirmed } from "@adapters/mcp";
import { readMcpServerProfiles, type ChatMcpServer, type McpServerProfile } from "@core/mcp";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { eventually } from "../../support/async";
import { mcpServerProfile } from "../../support/mcpProfiles";

const t = createTranslator("en").t;

function syncedProfile(args = ["--root", "x".repeat(310)]): McpServerProfile {
  return readMcpServerProfiles([
    {
      id: "files",
      name: "Files",
      transport: {
        kind: "stdio",
        command: "/opt/fs‮exe",
        args,
        env: [
          { name: "TOKEN", value: "s3cret-token", secret: true },
          { name: "MODE", value: "ro", secret: false },
        ],
      },
    },
  ])[0]!;
}

function mountChat(
  servers: ChatMcpServer[],
  options: Partial<McpServersControllerOptions> = {},
): McpServersController {
  const controller = new McpServersController({
    t,
    desktop: true,
    launchAllowed: (profile) => profile.id !== "files",
    checks: { subscribe: () => () => {}, isChecking: () => false },
    getServers: () => servers,
    isRunning: () => false,
    getToollessModelName: () => null,
    setServerEnabled: async () => {},
    setServersEnabled: async () => {},
    checkServer: async () => {},
    resetServers: async () => {},
    openSettings: () => {},
    requestClose: () => {},
    onServersChanged: () => {},
    ...options,
  });
  controller.mount(document.body.createDiv());
  return controller;
}

function renderSection(profile: McpServerProfile) {
  const app = new App();
  const trust = new ObsidianMcpLaunchTrust(app as unknown as ObsidianApp);
  const settings = { ...structuredClone(DEFAULT_SETTINGS), mcpServers: [profile] };
  const check = vi.fn();
  const container = document.body.createDiv();
  const render = () => {
    container.empty();
    new McpServersSection({
      app: app as unknown as ObsidianApp,
      t,
      settings,
      desktop: true,
      checks: { check, isChecking: () => false },
      launchTrust: trust,
      saveSettings: async () => {},
      requestRedisplay: render,
    }).render(container);
  };
  render();
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLElement>("button, [aria-label]")).find(
      (candidate) =>
        candidate.getAttribute("aria-label") === label || candidate.textContent === label,
    )!;
  const typeInto = (current: string, value: string) => {
    const input = Array.from(document.querySelectorAll<HTMLInputElement>("input"))
      .filter((candidate) => candidate.value === current)
      .at(-1)!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  const allow = () => document.querySelector<HTMLButtonElement>(".attest-mcp-modal__launch-allow")!;
  const save = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button.mod-cta")).at(-1)!.click();
  return { app, trust, settings, container, check, button, typeInto, allow, save };
}

describe("MCP launch confirmation on this device", () => {
  beforeEach(() => installObsidianDomHelpers());
  afterEach(() => resetDom());

  it("shows an unconfirmed synced command in full and allows it only after secrets are shown", () => {
    const view = renderSection(syncedProfile());
    const profile = view.settings.mcpServers[0]!;

    expect(view.container.textContent).toContain("Needs confirmation on this device");
    view.button("Edit MCP server").click();
    const notice = () => document.querySelector(".attest-mcp-modal__launch")!.textContent!;
    expect(notice()).toContain("/opt/fs\\u202Eexe");
    expect(notice()).toContain("x".repeat(310));
    expect(notice()).toContain("TOKEN=(hidden)");
    expect(notice()).toContain("MODE=ro");
    expect(notice()).toContain("Show the hidden values before allowing the launch.");
    expect(notice()).not.toContain("s3cret-token");
    view.allow().click();
    expect(view.allow().disabled).toBe(true);
    expect(mcpLaunchConfirmed(view.trust, profile)).toBe(false);

    view.button("Show values").click();
    expect(notice()).toContain("TOKEN=s3cret-token");
    expect(notice()).not.toContain("Show the hidden values");
    view.allow().click();

    expect(mcpLaunchConfirmed(view.trust, profile)).toBe(true);
    expect(document.querySelector(".attest-mcp-modal__launch")).toBeNull();
    expect(view.container.textContent).not.toContain("Needs confirmation on this device");
    expect(JSON.stringify(view.settings)).not.toMatch(/[0-9a-f]{64}/);
    expect(JSON.stringify([...view.app.localStorage.values()])).not.toContain("fs");
  });

  it("refuses to confirm a value longer than the notice shows", () => {
    const view = renderSection(syncedProfile(["x".repeat(MCP_LAUNCH_VALUE_CHARS + 1)]));
    view.button("Edit MCP server").click();
    view.button("Show values").click();

    expect(view.allow().disabled).toBe(true);
    expect(document.querySelector(".attest-mcp-modal__launch")!.textContent).toContain(
      "This command is too long to confirm here.",
    );
  });

  it("never confirms a synced command by saving and keeps an allowed one confirmed through an edit", async () => {
    const view = renderSection(syncedProfile());
    view.button("Edit MCP server").click();
    view.typeInto("Files", "Renamed");
    view.save();
    await eventually(() => expect(view.settings.mcpServers[0]!.name).toBe("Renamed"));
    view.button("More actions for Renamed").click();
    const check = document.querySelector<HTMLElement>('.menu-item[data-icon="flask-conical"]')!;
    expect(check.getAttribute("aria-disabled")).toBe("true");
    check.click();

    expect(mcpLaunchConfirmed(view.trust, view.settings.mcpServers[0]!)).toBe(false);
    expect([...view.app.localStorage.values()]).toEqual([]);
    expect(view.check).not.toHaveBeenCalled();

    view.button("Edit MCP server").click();
    view.typeInto("/opt/fs\u202Eexe", "/opt/fs");
    view.save();
    await eventually(() =>
      expect(view.settings.mcpServers[0]!.transport).toMatchObject({ command: "/opt/fs" }),
    );
    expect(mcpLaunchConfirmed(view.trust, view.settings.mcpServers[0]!)).toBe(false);

    confirmMcpLaunch(view.trust, view.settings.mcpServers[0]!);
    view.button("Edit MCP server").click();
    view.typeInto("/opt/fs", "/opt/files");
    view.save();
    await eventually(() =>
      expect(view.settings.mcpServers[0]!.transport).toMatchObject({ command: "/opt/files" }),
    );
    const saved = view.settings.mcpServers[0]!;
    expect(mcpLaunchConfirmed(view.trust, saved)).toBe(true);

    view.button(`More actions for ${saved.name}`).click();
    const menu = Array.from(document.body.querySelectorAll(".menu")).at(-1)!;
    const remove = menu.querySelector<HTMLElement>('.menu-item[data-icon="trash"]')!;
    expect(remove.classList.contains("is-warning")).toBe(true);
    remove.click();
    view.button("Delete").click();

    await eventually(() => expect(view.settings.mcpServers).toEqual([]));
    expect(mcpLaunchConfirmed(view.trust, saved)).toBe(false);
  });

  it("asks for confirmation in the chat window without checking the server itself", () => {
    const servers = [{ profile: syncedProfile(), enabled: false, overridden: false }];
    const checkServer = vi.fn(async () => {});
    const controller = mountChat(servers, {
      checkServer,
      setServerEnabled: async (_id, enabled) => {
        servers[0] = { ...servers[0]!, enabled };
      },
    });

    expect(document.querySelector(".attest-mcp-chat__master")).toBeNull();
    document.querySelector<HTMLButtonElement>(".attest-mcp-chat__switch")!.click();

    expect(document.querySelector(".attest-mcp-chat__status")!.textContent).toContain(
      "Needs confirmation on this device",
    );
    expect(checkServer).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("turns every server on from the master switch with one write and checks only newly enabled confirmed ones", () => {
    const servers = [
      { profile: mcpServerProfile("web", false), enabled: false, overridden: false },
      { profile: syncedProfile(), enabled: false, overridden: false },
      { profile: mcpServerProfile("docs", true), enabled: true, overridden: false },
    ];
    const checkServer = vi.fn(async () => {});
    const setServerEnabled = vi.fn(async () => {});
    const setServersEnabled = vi.fn(async (enabled: boolean) => {
      for (const server of servers) server.enabled = enabled;
    });
    const controller = mountChat(servers, { checkServer, setServerEnabled, setServersEnabled });
    const master = () =>
      document.querySelector<HTMLButtonElement>(".attest-mcp-chat__master [role=switch]")!;

    master().click();

    expect(setServersEnabled.mock.calls).toEqual([[true]]);
    expect(setServerEnabled).not.toHaveBeenCalled();
    expect(checkServer.mock.calls).toEqual([["web"]]);
    expect(master().getAttribute("aria-checked")).toBe("true");

    master().click();
    expect(setServersEnabled.mock.calls).toEqual([[true], [false]]);
    controller.dispose();
  });

  it("disables the master switch when no server runs on this platform", () => {
    const stdio = [syncedProfile(), { ...syncedProfile(), id: "more" }];
    const controller = mountChat(
      stdio.map((profile) => ({ profile, enabled: false, overridden: false })),
      { desktop: false },
    );

    expect(
      document.querySelector<HTMLButtonElement>(".attest-mcp-chat__master [role=switch]")!.disabled,
    ).toBe(true);
    controller.dispose();
  });
});
