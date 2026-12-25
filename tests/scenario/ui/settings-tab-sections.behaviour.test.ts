// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Setting } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";
import type { SettingGroup } from "obsidian";

import {
  DEFAULT_SETTINGS,
  cloneIndexProfile,
  DEFAULT_INDEX_PROFILE,
  fetchAvailableModels,
  startChatProfileProbes,
} from "@adapters/settings";
import type { ChatModelProfile, AttestSettings, ServerProfile } from "@adapters/settings";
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
      .querySelector<HTMLElement>('[data-attest-row="web-sources"]')!
      .querySelector("button")!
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
