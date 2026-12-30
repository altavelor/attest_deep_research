// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, takeNotices } from "../support/obsidian";

import { createTranslator } from "@adapters/i18n";
import { readMcpServerProfiles, type McpServerProfile } from "@core/mcp";
import { McpServerProfileModal } from "@apps/obsidian/ui/settings/mcp";
import { applyBearerToken } from "@apps/obsidian/ui/settings/mcp/mcpProfileDraft";
import type { App as ObsidianApp } from "obsidian";
import { installObsidianDomHelpers, resetDom } from "../support/domHarness";
import { settle } from "../support/async";

const t = createTranslator("en").t;

const tracker: McpServerProfile = readMcpServerProfiles([
  {
    id: "mcp-tracker",
    name: "Tracker",
    enabledByDefault: true,
    transport: {
      kind: "streamable-http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "Authorization", value: "Bearer secret-token", secret: true }],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
])[0];

function openModal(profile?: McpServerProfile, desktop = true) {
  const onSave = vi.fn(async (_profile: McpServerProfile) => {});
  const modal = new McpServerProfileModal(new App() as unknown as ObsidianApp, {
    t,
    desktop,
    profile,
    profiles: [tracker],
    onSave,
  });
  modal.open();
  return { modal, onSave };
}

function typeInto(container: HTMLElement, settingName: string, value: string): void {
  const setting = Array.from(container.querySelectorAll(".setting-item")).find(
    (item) => item.firstElementChild?.textContent === settingName,
  );
  const input = setting!.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

describe("McpServerProfileModal", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("refuses to save a server whose name another server already uses", async () => {
    const { modal, onSave } = openModal();
    typeInto(modal.contentEl, "Name", "Tracker");
    typeInto(modal.contentEl, "URL", "https://other.example/mcp");

    modal.contentEl.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
    await settle();

    expect(onSave).not.toHaveBeenCalled();
    expect(takeNotices().map((notice) => notice.message)).toEqual(["Server name must be unique."]);
  });

  it("drops a removed header from the saved profile", async () => {
    const { modal, onSave } = openModal(tracker);

    modal.contentEl.querySelector<HTMLButtonElement>('button[aria-label="Remove"]')!.click();
    const save = modal.contentEl.querySelector<HTMLButtonElement>("button.mod-cta")!;
    save.click();
    save.click();
    await settle();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      id: "mcp-tracker",
      transport: { kind: "streamable-http", headers: [] },
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("replaces any authorization header with one secret bearer header and clears it when empty", () => {
    const headers = applyBearerToken(
      [
        { name: "authorization", value: "Basic old", secret: false },
        { name: "X-Team", value: "a", secret: false },
      ],
      " t ",
    );

    expect(headers).toEqual([
      { name: "X-Team", value: "a", secret: false },
      { name: "Authorization", value: "Bearer t", secret: true },
    ]);
    expect(applyBearerToken(headers, "")).toEqual([{ name: "X-Team", value: "a", secret: false }]);
  });

  it("hides stdio on mobile and opens a stdio profile there read-only", () => {
    const fresh = openModal(undefined, false).modal;
    const options = Array.from(fresh.contentEl.querySelectorAll("option")).map((o) => o.value);
    const files = readMcpServerProfiles([
      { id: "fs", name: "Files", transport: { kind: "stdio", command: "npx" } },
    ])[0];
    const stdio = openModal(files, false).modal;

    expect(options).not.toContain("stdio");
    expect(stdio.contentEl.querySelector("button.mod-cta")).toBeNull();
    expect(stdio.contentEl.querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
    const roleSelect = stdio.contentEl
      .querySelector<HTMLOptionElement>('option[value="web-search"]')!
      .closest("select")!;
    expect(roleSelect.disabled).toBe(true);
    expect(
      stdio.contentEl.querySelector<HTMLTextAreaElement>(".attest-mcp-modal__usage")!.disabled,
    ).toBe(true);
  });
});
