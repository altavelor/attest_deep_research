// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Setting } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";
import type { SettingGroup } from "obsidian";

import {
  DEFAULT_SETTINGS,
  readSettings,
  cloneIndexProfile,
  DEFAULT_INDEX_PROFILE,
  fetchAvailableModels,
  startChatProfileProbes,
} from "@adapters/settings";
import type { ChatModelProfile, AttestSettings, ServerProfile } from "@adapters/settings";
import {
  McpError,
  readMcpCatalogSnapshot,
  readMcpServerProfiles,
  type McpCatalogSnapshot,
} from "@core/mcp";
import { AttestSettingTab } from "@apps/obsidian/ui/SettingsTab";
import AttestPluginClass from "@apps/obsidian/main";
import type AttestPlugin from "@apps/obsidian/main";
import {
  advanceTime,
  installObsidianDomHelpers,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { eventually, settle } from "../../support/async";
import { mcpProfileWithTools } from "../../support/mcpProfiles";
import { takeNotices } from "../../support/obsidian";
import { deferred } from "../../support/subAgentSessions";

vi.mock("@adapters/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@adapters/settings")>();
  return {
    ...actual,
    fetchAvailableModels: vi.fn(async () => ({ models: [], message: "no models" })),
    startChatProfileProbes: vi.fn(),
  };
});

function clickMcpRowAction(container: HTMLElement, label: string): void {
  container.querySelector<HTMLElement>('[data-attest-row^="mcp:"] [aria-haspopup="menu"]')!.click();
  const menu = Array.from(document.body.querySelectorAll<HTMLElement>(".menu")).at(-1)!;
  Array.from(menu.querySelectorAll<HTMLElement>(".menu-item"))
    .find((item) => item.textContent === label)!
    .click();
}

function serverProfile(): ServerProfile {
  return {
    id: "server",
    name: "Server",
    apiFormat: "openai-compatible",
    baseUrl: "http://localhost:1234/v1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function chatProfile(): ChatModelProfile {
  return {
    id: "chat",
    name: "Chat",
    serverProfileId: "server",
    modelName: "model",
    toolsEnabled: true,
    reasoning: { mode: "on", effort: "medium", summary: "off" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function createSettings(): AttestSettings {
  return {
    ...DEFAULT_SETTINGS,
    indexProfiles: [DEFAULT_INDEX_PROFILE].map(cloneIndexProfile),
    embeddingModelProfiles: [],
    serverProfiles: [serverProfile()],
    chatModelProfiles: [chatProfile()],
    newChatDefaults: { ...DEFAULT_SETTINGS.newChatDefaults, chatModelProfileId: "chat" },
  };
}

function createTab(settings = createSettings()): AttestSettingTab {
  const app = new App();
  const plugin = new AttestPluginClass(app as unknown as ObsidianApp, {
    id: "attest",
    name: "Attest",
    version: "0.0.0",
    minAppVersion: "1.0.0",
    author: "test",
    description: "test",
  });
  plugin.settings = settings;
  const tab = new AttestSettingTab(app as unknown as ObsidianApp, plugin as AttestPlugin);
  tab.display();
  return tab;
}

function renderTab(): HTMLElement {
  return createTab().containerEl;
}

function settingNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll(".setting-item"))
    .map((item) => item.firstElementChild?.textContent?.trim() ?? "")
    .filter((name) => name.length > 0);
}

describe("settings tab sections", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    useDomFakeTimers();
  });

  afterEach(() => {
    restoreDomTimers();
    resetDom();
    vi.restoreAllMocks();
  });

  it("lets open chat views pick up a settings change while they stay open", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    const refreshed = vi.spyOn(plugin, "refreshChatViews").mockImplementation(() => {});
    const setting = Array.from(tab.containerEl.querySelectorAll(".setting-item")).find(
      (item) => item.firstElementChild?.textContent?.trim() === "Use linked notes",
    );
    const toggle = setting?.querySelector<HTMLInputElement>('input[type="checkbox"]');

    toggle?.click();
    await eventually(() => expect(refreshed).toHaveBeenCalled());

    expect(toggle).toBeDefined();
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it("saves multiline system prompt additions in Advanced and lets users clear them", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    const advanced = tab.containerEl.querySelector<HTMLButtonElement>(
      'button[aria-controls^="attest-group-advanced-"]',
    )!;
    const content = tab.containerEl.querySelector(`#${advanced.getAttribute("aria-controls")}`)!;
    expect(content.hasAttribute("hidden")).toBe(true);
    advanced.click();
    const input = content.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="System prompt additions"]',
    )!;
    expect(input.value).toBe("");

    const additions = "Use metric units.\nList open questions.";
    input.value = additions;
    input.dispatchEvent(new Event("change"));
    await eventually(async () =>
      expect(readSettings(await plugin.loadData()).systemPromptAdditions).toBe(additions),
    );
    tab.display();
    const restored = tab.containerEl.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="System prompt additions"]',
    )!;
    expect(restored.value).toBe(additions);

    restored.value = "";
    restored.dispatchEvent(new Event("change"));
    await eventually(async () =>
      expect(readSettings(await plugin.loadData()).systemPromptAdditions).toBe(""),
    );
  });

  it("reports a failed system prompt save and keeps the previous setting", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockRejectedValueOnce(new Error("Disk unavailable"));
    const input = tab.containerEl.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="System prompt additions"]',
    )!;
    input.value = "Use metric units.";
    input.dispatchEvent(new Event("change"));

    const row = input.closest(".setting-item")!;
    await eventually(() =>
      expect(row.querySelector('[role="status"]')?.textContent).toBe(
        "Could not save the system prompt additions.",
      ),
    );
    expect(plugin.settings.systemPromptAdditions).toBe("");
    expect(input.value).toBe("Use metric units.");
  });

  it("scrolls to the MCP section once per request and ignores a request with no settings window", () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    const scrolled: string[] = [];
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.textContent ?? "");
    });
    plugin.openSettingsTab("mcp");
    tab.display();
    expect(scrolled).toEqual([]);

    Reflect.set(tab.app, "setting", { open: () => {}, openTabById: () => {} });
    plugin.openSettingsTab("mcp");
    tab.display();
    tab.display();
    plugin.openSettingsTab();
    tab.display();
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]).toContain("MCP servers");
  });

  it("adds an HTTP MCP server through its window and lets open chats pick it up", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    const refreshed = vi.spyOn(plugin, "refreshChatViews").mockImplementation(() => {});
    const add = tab.containerEl.querySelector<HTMLButtonElement>(
      'button[aria-label="Add MCP server"]',
    )!;
    expect(add.textContent).toBe("");
    expect(add.getAttribute("data-icon")).toBe("plus");
    add.click();
    const modal = document.body.querySelector<HTMLElement>(".attest-profile-modal")!;
    expect(
      modal.querySelector('option[value="streamable-http"], option[value="stdio"]'),
    ).toBeNull();
    for (const [name, value] of [
      ["Name", "Tracker"],
      ["URL", "https://tracker.example/mcp"],
    ]) {
      const input = Array.from(modal.querySelectorAll(".setting-item"))
        .find((item) => item.firstElementChild?.textContent === name)!
        .querySelector("input")!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }

    modal.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
    await eventually(() => expect(refreshed).toHaveBeenCalled());

    expect(plugin.settings.mcpServers).toMatchObject([
      {
        name: "Tracker",
        transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      },
    ]);
    tab.display();
    const saved = vi.mocked(plugin.saveSettings).mock.calls.length;
    expect(
      tab.containerEl.querySelector('[data-attest-row^="mcp:"] input[type="checkbox"]'),
    ).toBeNull();
    const dot = tab.containerEl.querySelector<HTMLButtonElement>(
      'button[aria-label="Tracker: on in new chats. Click to turn it off."]',
    )!;
    expect(dot.classList.contains("is-on")).toBe(true);
    expect(dot.title).toBe("Tracker: on in new chats. Click to turn it off.");
    dot.click();
    await eventually(() => expect(plugin.saveSettings).toHaveBeenCalledTimes(saved + 1));
    expect(plugin.settings.mcpServers[0].enabledByDefault).toBe(false);
    tab.display();
    expect(
      tab.containerEl
        .querySelector('button[aria-label="Tracker: off in new chats. Click to turn it on."]')
        ?.classList.contains("is-off"),
    ).toBe(true);
  });

  it("removes an MCP server only after the deletion is confirmed", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    plugin.settings.mcpServers = readMcpServerProfiles([
      { id: "mcp-a", name: "Tracker", transport: { kind: "stdio", command: "npx" } },
    ]);
    tab.display();
    clickMcpRowAction(tab.containerEl, "Delete server");
    const confirm = document.body.querySelector<HTMLElement>(".attest-profile-modal")!;
    expect(confirm.textContent).toContain("Delete the MCP server “Tracker”?");
    expect(plugin.settings.mcpServers).toHaveLength(1);

    const release = vi.spyOn(plugin.mcp.client, "release");
    const forget = vi.spyOn(plugin.mcp.approvals, "forgetServer");
    confirm.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
    await eventually(() => expect(plugin.settings.mcpServers).toEqual([]));
    expect(release).toHaveBeenCalledWith("mcp-a");
    expect(forget).toHaveBeenCalledWith("mcp-a");
  });

  it("warns when the enabled servers offer more tools than the model gets", () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    plugin.settings.mcpServers = [
      mcpProfileWithTools(
        "mcp-a",
        "Tracker",
        Array.from({ length: 65 }, (_, index) => `tool_${index}`),
      ),
    ];
    tab.display();
    expect(tab.containerEl.textContent).toContain(
      "Enabled servers provide 65 tools; the model gets the first 64.",
    );
  });

  it("forgets chat MCP permissions when a list check or a window save changes a known tool", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    const stored = mcpProfileWithTools("mcp-a", "Tracker", ["search"]);
    const catalog = stored.catalog!;
    const changed = (readOnlyHint: boolean, description?: string) => ({
      ...catalog,
      tools: [{ ...catalog.tools[0]!, readOnlyHint, ...(description ? { description } : {}) }],
    });
    vi.spyOn(plugin.mcp.client, "inspect")
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce(changed(true))
      .mockResolvedValueOnce(changed(true, "Search issues"));
    const forget = vi.spyOn(plugin.mcp.approvals, "forgetServer");
    plugin.settings.mcpServers = [stored];
    tab.display();
    const check = async (count: number) => {
      clickMcpRowAction(tab.containerEl, "Check connection");
      await eventually(() => expect(plugin.mcp.client.inspect).toHaveBeenCalledTimes(count));
      await eventually(() => expect(plugin.mcp.catalog.isChecking("mcp-a")).toBe(false));
      await settle();
    };
    await check(1);
    expect(forget).not.toHaveBeenCalled();
    await check(2);
    expect(forget.mock.calls).toEqual([["mcp-a"]]);

    Array.from(tab.containerEl.querySelectorAll('[data-attest-row^="mcp:"]'))
      .find((item) => item.textContent?.includes("Tracker"))!
      .querySelector<HTMLButtonElement>('[role="button"][aria-label="Edit MCP server"]')!
      .click();
    const modal = Array.from(
      document.body.querySelectorAll<HTMLElement>(".attest-profile-modal"),
    ).at(-1)!;
    Array.from(modal.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Check connection")!
      .click();
    await eventually(() => expect(modal.textContent).toContain("Search issues"));
    modal.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
    await eventually(() => expect(forget.mock.calls).toEqual([["mcp-a"], ["mcp-a"]]));
  });

  it("stores the checked catalog and keeps it when a later check fails", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    const catalog = readMcpCatalogSnapshot({
      protocolVersion: "2025-11-25",
      serverInfo: { name: "tracker" },
      supports: { tools: true },
      tools: [{ name: "search" }, { name: "create" }],
      checkedAt: "2026-01-01T00:00:00.000Z",
    })!;
    const inspect = vi
      .spyOn(plugin.mcp.client, "inspect")
      .mockResolvedValueOnce(catalog)
      .mockRejectedValueOnce(new McpError("mcp-unauthorized"));
    plugin.settings.mcpServers = readMcpServerProfiles([
      {
        id: "mcp-a",
        name: "Tracker",
        enabledByDefault: true,
        role: "database",
        transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      },
    ]);
    tab.display();
    const status = () =>
      Array.from(tab.containerEl.querySelectorAll('[data-attest-row^="mcp:"]'))
        .map((item) => item.textContent ?? "")
        .find((text) => text.includes("Tracker")) ?? "";
    const check = () => clickMcpRowAction(tab.containerEl, "Check connection");

    expect(status()).toContain("HTTP · Database");
    check();
    await eventually(() => expect(status()).toContain("Tools 2 of 2"));
    expect(plugin.settings.mcpServers[0].catalog).toEqual(catalog);

    check();
    await eventually(() =>
      expect(status()).toContain("Error: The MCP server rejected the credentials."),
    );
    expect(plugin.settings.mcpServers[0].catalog).toEqual(catalog);

    let answer: (value: McpCatalogSnapshot) => void = () => {};
    inspect.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    check();
    await settle();
    const edited = plugin.settings.mcpServers[0];
    plugin.settings.mcpServers = [
      {
        ...edited,
        transport: { kind: "streamable-http", url: "https://other.example/mcp", headers: [] },
      },
    ];
    answer({ ...catalog, tools: [] });
    await eventually(() => expect(plugin.mcp.catalog.isChecking("mcp-a")).toBe(false));
    await settle();
    expect(plugin.settings.mcpServers[0].catalog).toEqual(catalog);
    expect(plugin.settings.mcpServers[0].lastCheckError?.code).toBe("mcp-unauthorized");
  });

  it("saves a check that ends after the tab is hidden without redrawing the hidden tab", async () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    vi.spyOn(plugin, "saveSettings").mockResolvedValue(undefined);
    const catalog = readMcpCatalogSnapshot({
      protocolVersion: "2025-11-25",
      serverInfo: { name: "tracker" },
      supports: {},
      checkedAt: "2026-01-01T00:00:00.000Z",
    })!;
    let answer: (value: McpCatalogSnapshot) => void = () => {};
    vi.spyOn(plugin.mcp.client, "inspect").mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    plugin.settings.mcpServers = readMcpServerProfiles([
      {
        id: "mcp-a",
        name: "Tracker",
        transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      },
    ]);
    tab.display();
    clickMcpRowAction(tab.containerEl, "Check connection");
    await settle();

    tab.hide();
    const display = vi.spyOn(tab, "display");
    answer(catalog);
    await eventually(() => expect(plugin.settings.mcpServers[0].catalog).toEqual(catalog));
    const again = plugin.mcp.catalog.check(plugin.settings.mcpServers[0]);
    await settle();
    answer(catalog);
    await again;

    expect(display).not.toHaveBeenCalled();
  });

  it("offers the wizard again once the vault is configured", () => {
    const tab = createTab();
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    const opened = vi.spyOn(plugin, "openOnboarding").mockImplementation(() => {});
    tab.display();
    const names = settingNames(tab.containerEl);
    expect(names).toContain("Setup wizard");

    const rerun = Array.from(tab.containerEl.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Run setup again",
    );
    rerun?.click();

    expect(rerun).toBeDefined();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(typeof opened.mock.calls[0][0]).toBe("function");
  });

  it("renders the retrieval, search, and web controls the tab owns", () => {
    const names = settingNames(renderTab());

    expect(names.filter((name) => name === "Include active file as context")).toHaveLength(1);
    expect(names).toContain("Use linked notes");
    expect(names).toContain("Expand search query");
    expect(names).toContain("Use web for freshness questions");
    expect(names).toContain("Debug mode");
  });

  it("exposes searchable definitions that render the complete settings UI", () => {
    const tab = createTab();
    const [rawDefinition] = tab.getSettingDefinitions();
    const definition = rawDefinition as
      | {
          name: string;
          aliases?: string[];
          render: (setting: import("obsidian").Setting, group: SettingGroup) => void | (() => void);
        }
      | undefined;

    expect(definition?.name).toBe("Attest");
    expect(definition?.aliases).toContain("web search");
    if (!definition) throw new Error("Expected render definition");

    const host = document.createElement("div");
    const cleanup = definition.render(
      new Setting(host) as unknown as import("obsidian").Setting,
      {} as SettingGroup,
    );

    expect(settingNames(host)).toContain("Use web for freshness questions");
    expect(cleanup).toBeTypeOf("function");
    cleanup?.();
  });

  it("keeps the scroll offset when a section asks for a redisplay", () => {
    const tab = createTab();
    const container = tab.containerEl;
    const empty = container.empty.bind(container);
    // A real browser clamps scrollTop to 0 once the emptied content collapses;
    // happy-dom has no layout, so the redisplay must be told to do the same.
    container.empty = () => {
      empty();
      container.scrollTop = 0;
    };
    container.scrollTop = 240;

    tab.display();

    expect(container.scrollTop).toBe(240);
  });

  it("does not redraw a hidden tab when a dialog opened from it closes", () => {
    const tab = createTab();
    tab.containerEl
      .querySelector<HTMLElement>('[data-attest-row="web-sources"] [role="button"]')!
      .click();
    const dialog = document.body.querySelector<HTMLElement>('[data-attest-modal="web-sources"]')!;
    tab.hide();
    const marker = tab.containerEl.createDiv({ cls: "hidden-marker" });

    dialog.parentElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(tab.containerEl.contains(marker)).toBe(true);
  });

  it("keeps chat tests locked across redraws and leaves closed settings closed", async () => {
    const settings = createSettings();
    settings.chatModelProfiles[0]!.reasoning.mode = "off";
    const tab = createTab(settings);
    const refresh = vi.mocked(fetchAvailableModels);
    const probe = vi.mocked(startChatProfileProbes);
    refresh.mockClear();
    probe.mockClear();
    takeNotices();
    const metadata = deferred<Awaited<ReturnType<typeof fetchAvailableModels>>>();
    refresh.mockReturnValueOnce(metadata.promise);
    const testButton = () =>
      tab.containerEl.querySelector<HTMLButtonElement>(
        '[data-attest-row="chat:chat"] .attest-settings__test-capabilities-action',
      )!;
    const openTestMenu = () => {
      tab.containerEl
        .querySelector<HTMLElement>('[data-attest-row="chat:chat"] [aria-haspopup="menu"]')!
        .click();
      const menu = Array.from(document.body.querySelectorAll(".menu")).at(-1)!;
      return menu.querySelector<HTMLElement>(".menu-item")!;
    };
    const staleTest = openTestMenu();
    testButton().click();
    tab.hide();
    tab.display();

    const pendingButton = testButton();
    const pendingMenu = openTestMenu();
    staleTest.click();
    pendingButton.click();
    pendingMenu.click();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(pendingButton.disabled).toBe(true);
    expect(pendingMenu.getAttribute("aria-disabled")).toBe("true");
    expect(probe).not.toHaveBeenCalled();

    tab.hide();
    const hiddenDuringRefresh = testButton();
    metadata.resolve({ ok: true, models: [], message: "no models" });
    await eventually(() => expect(probe).toHaveBeenCalledTimes(1));
    expect(testButton()).toBe(hiddenDuringRefresh);

    tab.display();
    const [tasks] = probe.mock.calls[0]!;
    expect(tasks.probeResponses).toBeDefined();
    expect(testButton().disabled).toBe(true);
    await tasks.onTools({
      calls: false,
      choiceRequired: false,
      choiceSpecific: false,
      parallelCalls: false,
      probeAuditData: { ranAt: "now", results: { required: [], specific: [], auto: [] } },
    });
    await tasks.onResponses({
      source: "probe",
      responses: false,
      continuation: false,
      summary: false,
      efforts: [],
    });
    expect(tasks.probeVision).toBeDefined();
    expect(testButton().disabled).toBe(true);
    await tasks.onVision?.({
      supported: false,
      audit: {
        ranAt: "now",
        modelName: "model",
        apiFormat: "openai-compatible",
        outcome: "unsupported-ignored",
        expected: [],
        reply: "",
      },
    });
    await advanceTime(0);
    expect(testButton().disabled).toBe(false);
    takeNotices();

    const failingMetadata = deferred<Awaited<ReturnType<typeof fetchAvailableModels>>>();
    refresh.mockReturnValueOnce(failingMetadata.promise);
    openTestMenu().click();
    expect(testButton().disabled).toBe(true);
    tab.hide();
    const hiddenDuringFailure = testButton();
    failingMetadata.reject(new Error("Refresh failed"));
    await settle();
    expect(testButton()).toBe(hiddenDuringFailure);
    expect(takeNotices().map((notice) => notice.message)).toContain(
      "Capability detection failed for Chat.",
    );

    tab.display();
    expect(testButton().disabled).toBe(false);
    expect(openTestMenu().getAttribute("aria-disabled")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("renders every new chat default with its source options", () => {
    const container = renderTab();
    const names = settingNames(container);

    expect(names).toContain("Default source");
    expect(names).toContain("Default index");
    expect(names).toContain("Default mode");
    expect(names).toContain("Default model");
    expect(names).toContain("Include active file as context");

    const sourceOptions = Array.from(
      container.querySelectorAll<HTMLSelectElement>("select"),
    ).flatMap((select) =>
      Array.from(select.options).some((option) => option.value === "indexAndWeb")
        ? [Array.from(select.options).map((option) => option.textContent)]
        : [],
    );
    expect(sourceOptions).toEqual([["None", "Index", "Web", "Index + Web"]]);
  });

  it("disables the thinking default for a model without a verified agent capability", () => {
    const container = renderTab();
    const modeSelect = Array.from(container.querySelectorAll<HTMLSelectElement>("select")).find(
      (select) => Array.from(select.options).some((option) => option.value === "thinking"),
    );

    expect(modeSelect).toBeDefined();
    expect(
      Array.from(modeSelect!.options).find((option) => option.value === "thinking")?.disabled,
    ).toBe(true);
  });

  it("derives a single chat default badge and leaves selection to New chat defaults", async () => {
    const settings = createSettings();
    settings.chatModelProfiles.push({ ...chatProfile(), id: "other", name: "Other chat" });
    const tab = createTab(settings);
    const plugin = (tab as unknown as { plugin: AttestPlugin }).plugin;
    const container = tab.containerEl;

    expect(container.querySelector('button[aria-label="Set as default model"]')).toBeNull();
    const badges = container.querySelectorAll(
      '[data-attest-row^="chat:"] .attest-setting-row__badge',
    );
    expect(badges).toHaveLength(1);
    expect(badges[0]?.textContent).toBe("Default");
    expect(badges[0]?.closest("[data-attest-row]")?.getAttribute("data-attest-row")).toBe(
      "chat:chat",
    );

    settings.chatModelProfiles.pop();
    settings.newChatDefaults.chatModelProfileId = "";
    const savedDefaults: string[] = [];
    vi.spyOn(plugin, "saveSettings").mockImplementation(async () => {
      savedDefaults.push(settings.newChatDefaults.chatModelProfileId);
    });
    container
      .querySelector<HTMLElement>('[data-attest-row="chat:chat"] [aria-label="Edit Chat"]')!
      .click();
    Array.from(document.body.querySelectorAll("button"))
      .find((button) => button.textContent === "Save")!
      .click();
    await eventually(() => {
      expect(savedDefaults).toEqual([""]);
      expect(document.body.querySelector(".attest-profile-modal")).toBeNull();
    });
  });

  it("renders the category headings in their declared order", () => {
    const container = renderTab();
    const headings = Array.from(
      container.querySelectorAll(".attest-settings__category-heading"),
    ).map((item) => item.firstElementChild?.textContent?.trim() ?? "");

    expect(headings).toEqual([
      "Attest",
      "Models",
      "MCP servers",
      "New chat defaults",
      "Data sources",
      "Retrieval",
      "General",
    ]);
  });

  it("renders the indexes group before the retrieval heading and one external sources group", () => {
    const container = renderTab();
    const groups = Array.from(container.querySelectorAll(".attest-setting-group-header"));
    const header = (title: string) =>
      groups.filter((item) => item.firstElementChild?.textContent === title);
    const retrieval = Array.from(
      container.querySelectorAll(".attest-settings__category-heading"),
    ).find((item) => item.firstElementChild?.textContent === "Retrieval")!;

    expect(header("Indexes")).toHaveLength(1);
    expect(header("External sources")).toHaveLength(1);
    expect(
      header("Indexes")[0]!.compareDocumentPosition(header("External sources")[0]!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      header("External sources")[0]!.compareDocumentPosition(retrieval) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("puts the gate hint inside the Data sources section when no chat model exists", () => {
    const settings = createSettings();
    settings.chatModelProfiles = [];
    const container = createTab(settings).containerEl;
    const heading = Array.from(
      container.querySelectorAll(".attest-settings__category-heading"),
    ).find((item) => item.firstElementChild?.textContent === "Data sources")!;
    const section = heading.closest(".attest-settings__gated-section")!;

    expect(section.querySelector(".attest-settings__gate-hint")?.textContent).toContain(
      "Add a chat model",
    );
    expect(section.querySelector("[inert]")?.contains(heading)).toBe(true);
  });
});
