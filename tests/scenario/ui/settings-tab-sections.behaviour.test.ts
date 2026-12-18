// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Setting } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";
import type { SettingGroup } from "obsidian";

import { DEFAULT_SETTINGS, cloneIndexProfile, DEFAULT_INDEX_PROFILE } from "@adapters/settings";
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
  installObsidianDomHelpers,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { eventually, settle } from "../../support/async";
import { mcpProfileWithTools } from "../../support/mcpProfiles";

vi.mock("@adapters/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@adapters/settings")>();
  return {
    ...actual,
    fetchAvailableModels: vi.fn(async () => ({ models: [], message: "no models" })),
    startChatProfileProbes: vi.fn(),
  };
});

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
    noteMutationAccess: false,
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

function createTab(): AttestSettingTab {
  const app = new App();
  const settings = createSettings();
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
    tab.containerEl.querySelector<HTMLButtonElement>('button[aria-label="Add servers"]')!.click();
    const modal = document.body.querySelector<HTMLElement>(".attest-profile-modal")!;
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
      tab.containerEl.querySelector(
        '.attest-settings-profile-list__actions input[type="checkbox"]',
      ),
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
    tab.containerEl.querySelector<HTMLButtonElement>('button[aria-label="Delete server"]')!.click();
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
      tab.containerEl
        .querySelector<HTMLButtonElement>('button[aria-label="Check connection"]')!
        .click();
      await eventually(() => expect(plugin.mcp.client.inspect).toHaveBeenCalledTimes(count));
      await eventually(() => expect(plugin.mcp.catalog.isChecking("mcp-a")).toBe(false));
      await settle();
    };
    await check(1);
    expect(forget).not.toHaveBeenCalled();
    await check(2);
    expect(forget.mock.calls).toEqual([["mcp-a"]]);

    Array.from(tab.containerEl.querySelectorAll(".attest-settings-profile-list__item"))
      .find((item) => item.textContent?.includes("Tracker"))!
      .querySelector<HTMLButtonElement>('button[aria-label="Edit profile"]')!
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
      Array.from(tab.containerEl.querySelectorAll(".attest-settings-profile-list__item"))
        .map((item) => item.textContent ?? "")
        .find((text) => text.includes("Tracker")) ?? "";
    const check = () =>
      tab.containerEl
        .querySelector<HTMLButtonElement>('button[aria-label="Check connection"]')!
        .click();

    expect(status()).toContain("HTTPDatabase");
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
    tab.containerEl
      .querySelector<HTMLButtonElement>('button[aria-label="Check connection"]')!
      .click();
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

  it("offers no default model badge or action in the chat model table", () => {
    const container = renderTab();

    expect(container.querySelector('button[aria-label="Set as default model"]')).toBeNull();
    expect(
      Array.from(container.querySelectorAll(".attest-settings-profile-list__status")).map(
        (status) => status.textContent,
      ),
    ).not.toContain("Default");
  });

  it("renders the category headings in their declared order", () => {
    const container = renderTab();
    const headings = Array.from(
      container.querySelectorAll(".attest-settings__category-heading"),
    ).map((item) => item.firstElementChild?.textContent?.trim() ?? "");

    expect(headings).toEqual([
      "Attest",
      "Model profiles",
      "MCP servers",
      "New chat defaults",
      "Retrieval",
      "Language",
    ]);
  });

  it("renders the indexing section before the advanced section", () => {
    const container = renderTab();
    const indexing = container.querySelector(".attest-settings-index-table");
    const advanced = container.querySelector(".attest-settings-advanced");

    expect(indexing).not.toBeNull();
    expect(advanced).not.toBeNull();
    expect(
      indexing!.compareDocumentPosition(advanced!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
