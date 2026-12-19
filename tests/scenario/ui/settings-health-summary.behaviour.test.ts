// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import {
  DEFAULT_SETTINGS,
  type AttestSettings,
  type ChatModelProfile,
  type ServerProfile,
} from "@adapters/settings";
import { AttestSettingTab } from "@apps/obsidian/ui/SettingsTab";
import { renderCollapsibleGroup } from "@apps/obsidian/ui/settings/collapsibleGroup";
import { revealRow } from "@apps/obsidian/ui/settings/revealRow";
import AttestPluginClass from "@apps/obsidian/main";
import type AttestPlugin from "@apps/obsidian/main";
import {
  advanceTime,
  createContainer,
  installObsidianDomHelpers,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import type { SettingsCapabilityProber } from "@apps/obsidian/ui/settings/SettingsCapabilityProber";

const now = "2026-01-01T00:00:00.000Z";

const server: ServerProfile = {
  id: "server",
  name: "Server",
  apiFormat: "openai-compatible",
  baseUrl: "http://localhost:1234/v1",
  createdAt: now,
  updatedAt: now,
};

function chat(verified: boolean): ChatModelProfile {
  return {
    id: "chat",
    name: "Chat",
    serverProfileId: "server",
    modelName: "model",
    toolsEnabled: true,
    noteMutationAccess: false,
    reasoning: { mode: "off", summary: "off" },
    capabilities: verified
      ? { chat: true, embeddings: false, tools: true, detectionSource: "metadata" }
      : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

function createTab(patch: Partial<AttestSettings>, rejectedSource = false) {
  const app = new App();
  const plugin = new AttestPluginClass(app as unknown as ObsidianApp, {
    id: "attest",
    name: "Attest",
    version: "0.0.0",
    minAppVersion: "1.0.0",
    author: "test",
    description: "test",
  });
  plugin.settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    indexProfiles: [],
    embeddingModelProfiles: [],
    webSources: [{ sourceId: "duckduckgo", activation: "auto", credentials: {} }],
    ...patch,
  };
  if (rejectedSource) {
    vi.spyOn(plugin.webSourceHealth, "getIssue").mockReturnValue({
      reason: "unauthorized",
      until: Number.POSITIVE_INFINITY,
    });
  }
  const tab = new AttestSettingTab(app as unknown as ObsidianApp, plugin as AttestPlugin);
  tab.display();
  const prober = (tab as unknown as { prober: SettingsCapabilityProber }).prober;
  vi.spyOn(prober, "refreshMetadataCapabilities").mockResolvedValue(undefined);
  return { tab, prober, root: tab.containerEl };
}

const healthRows = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(".attest-settings-health .attest-setting-row"));

const press = (row: HTMLElement, label: string) =>
  Array.from(row.querySelectorAll("button"))
    .find((button) => button.textContent === label)!
    .click();

describe("settings health summary", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    useDomFakeTimers();
  });

  afterEach(() => {
    restoreDomTimers();
    resetDom();
    vi.restoreAllMocks();
  });

  it("lists an untested model and a rejected source, tests the model and reveals the source row", async () => {
    const { tab, prober, root } = createTab(
      { serverProfiles: [server], chatModelProfiles: [chat(false)] },
      true,
    );
    const test = vi.spyOn(prober, "testChatProfile").mockResolvedValue(undefined);
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const rows = healthRows(root);

    expect(rows.map((row) => row.querySelector(".setting-item-name")?.textContent)).toEqual([
      "DuckDuckGo",
      "Chat",
    ]);
    press(rows[1]!, "Test");
    expect(test).toHaveBeenCalledWith("chat");

    const target = root.querySelector<HTMLElement>('[data-attest-row="web-sources"]')!;
    press(rows[0]!, "Fix");
    expect(scroll.mock.contexts[0]).toBe(target);
    expect(target.classList.contains("is-revealed")).toBe(true);
    await advanceTime(1600);
    expect(target.classList.contains("is-revealed")).toBe(false);

    press(rows[0]!, "Fix");
    tab.hide();
    expect(pendingTimerCount()).toBe(0);
  });

  it("opens the collapsed group of the row it reveals and restarts the pulse on a repeated reveal", async () => {
    const root = createContainer();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const group = renderCollapsibleGroup(root, {
      id: "g",
      title: "Group",
      summary: () => "",
      open: false,
    });
    const target = group.contentEl.createDiv({ attr: { "data-attest-row": "row" } });
    const reveal = () => revealRow(root, "row", (id) => id);
    expect(group.contentEl.hidden).toBe(true);

    reveal();
    expect(group.contentEl.hidden).toBe(false);

    await advanceTime(1000);
    reveal();
    await advanceTime(1000);
    expect(target.classList.contains("is-revealed")).toBe(true);
    await advanceTime(600);
    expect(target.classList.contains("is-revealed")).toBe(false);
  });

  it("shows all set without issue rows for a healthy setup and finds no row for an unknown id", () => {
    const { root } = createTab({ serverProfiles: [server], chatModelProfiles: [chat(true)] });

    expect(root.querySelector(".attest-settings-health")?.textContent).toContain("All set");
    expect(healthRows(root)).toEqual([]);
    expect(revealRow(root, "missing", (id) => id)).toBe(false);
  });

  it("renders no summary while no server exists", () => {
    const { root } = createTab({ serverProfiles: [], chatModelProfiles: [] });

    expect(root.querySelector(".attest-settings-health")).toBeNull();
  });
});
