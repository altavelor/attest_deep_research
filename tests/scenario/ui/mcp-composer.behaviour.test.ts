// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App, Platform, View, takeNotices } from "../../support/obsidian";
import type { WorkspaceLeaf as ObsidianWorkspaceLeaf } from "obsidian";

import {
  ATTEST_CHAT_VIEW_TYPE,
  AttestChatView,
  type AttestChatViewServices,
} from "@apps/obsidian/ui/chat/AttestChatView";
import { createTranslator } from "@adapters/i18n";
import { readMcpServerProfiles, type McpServerProfile } from "@core/mcp";
import type { McpClientPort } from "@application/ports";
import { McpCatalogService } from "@application/use-cases/mcp";
import {
  chatMcpChecks,
  checkStoredMcpServer,
  McpChangeNotifier,
} from "@apps/obsidian/composition/mcpStoredCheck";
import { settle } from "../../support/async";
import { askedAt } from "../../support/chatReport";
import { createTestSessionManager, gatedResearch } from "../../support/chatSessions";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { mcpProfileWithTools, mcpServerProfile } from "../../support/mcpProfiles";
import {
  FakeInspectionPort,
  inspectionSnapshot,
  sessionCard,
} from "../../support/subAgentInspection";

interface PendingCheck {
  serverId: string;
  finish(error?: boolean): void;
}

function createHarness(initial: McpServerProfile[], options: { toolsEnabled?: boolean } = {}) {
  const research = gatedResearch();
  const { manager, repository } = createTestSessionManager({
    createResearchService: research.service,
  });
  const port = new FakeInspectionPort();
  vi.spyOn(manager, "getSubAgentInspection").mockReturnValue(port);
  const state = { servers: initial, listGate: null as Promise<void> | null };
  const checks: PendingCheck[] = [];
  const client: Pick<McpClientPort, "inspect" | "dispose"> = {
    inspect: (profile) =>
      new Promise((resolve, reject) => {
        checks.push({
          serverId: profile.id,
          finish: (error = false) =>
            error ? reject(new Error("unreachable")) : resolve(catalogSnapshot()),
        });
      }),
    dispose: async () => {},
  };
  const catalog = new McpCatalogService(client);
  const changes = new McpChangeNotifier();
  const watch = chatMcpChecks(catalog, changes);
  const listeners = { size: 0 };
  const openMcpSettings = vi.fn();
  const settingsHost = {
    getSettings: () => ({
      get mcpServers() {
        return state.servers;
      },
      set mcpServers(value: McpServerProfile[]) {
        state.servers = value;
      },
    }),
    saveSettings: async () => {},
  };
  const services: AttestChatViewServices = {
    createResearchService: () => {
      throw new Error("The view must not create a research service.");
    },
    isWebSearchEnabled: () => true,
    getChatModel: () => "model",
    getAvailableChatModels: () => ["model"],
    getChatModelProfiles: () => [
      {
        id: "model",
        name: "Model",
        supportsAgentMode: true,
        toolsEnabled: options.toolsEnabled ?? true,
      },
    ],
    getDefaultChatModelProfileId: () => "model",
    getDefaultIndexProfileId: () => "index",
    getDefaultSearchMode: () => "webOnly",
    getDefaultResearchMode: () => "thinking",
    getMcpServers: () => state.servers,
    mcpChecks: {
      isChecking: (serverId) => watch.isChecking(serverId),
      subscribe: (listener) => {
        listeners.size += 1;
        const release = watch.subscribe(listener);
        return () => {
          listeners.size -= 1;
          release();
        };
      },
    },
    checkMcpServer: (serverId) =>
      checkStoredMcpServer(settingsHost, catalog, changes, serverId, { forgetServer: () => {} }),
    openMcpSettings,
    openSetup: () => {},
    getIndexProfiles: () => [],
    hasUsableIndex: () => true,
    getIndexSearchEmbedderWarning: () => undefined,
    getChatSourcesStatus: () => ({
      web: { kind: "off" },
      vault: { searched: false, indexName: "Index" },
    }),
    openIndexSettings: () => {},
    searchIndex: async () => ({ chunks: [] }),
    sessions: manager,
    listSavedChats: async () => {
      await state.listGate;
      return repository.listChats();
    },
    loadSavedChat: (id) => repository.loadChat(id),
    renameSavedChat: async () => {},
    setSavedChatFavorite: async () => {},
    getTranslator: () => createTranslator("en"),
    isDebugMode: () => false,
    shouldIncludeActiveFileContext: () => false,
  };
  const app = new App();
  app.workspace.registerViewFactory(
    ATTEST_CHAT_VIEW_TYPE,
    (leaf) =>
      new AttestChatView(leaf as unknown as ObsidianWorkspaceLeaf, services) as unknown as View,
  );
  return { app, manager, research, port, state, checks, listeners, openMcpSettings };
}

function catalogSnapshot() {
  return {
    protocolVersion: "2025-11-25",
    serverInfo: { name: "docs" },
    supports: { tools: true, prompts: false, resources: false },
    tools: [],
    prompts: [],
    resources: [],
    truncated: false,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

type Harness = ReturnType<typeof createHarness>;

async function openView(harness: Harness) {
  const leaf = harness.app.workspace.createLeaf();
  await leaf.setViewState({ type: ATTEST_CHAT_VIEW_TYPE, active: true });
  await settle();
  return { leaf, view: leaf.view as unknown as AttestChatView };
}

function mcpButton(view: AttestChatView): HTMLButtonElement | null {
  return view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__mcp-button");
}

function count(view: AttestChatView): string | null | undefined {
  return mcpButton(view)?.querySelector(".attest-chat__agents-button-count")?.textContent;
}

function rowOrder(view: AttestChatView): string[] {
  const indicator = view.contentEl.querySelector(".attest-chat__context-indicator")!;
  return Array.from(indicator.parentElement!.children).map((el) =>
    el.classList.contains("attest-chat__mcp-button")
      ? "mcp"
      : el.classList.contains("attest-chat__agents-button")
        ? "agents"
        : el === indicator
          ? "indicator"
          : el.querySelector(".attest-chat__dropdown--research-mode") ||
              el.classList.contains("attest-chat__dropdown--research-mode")
            ? "mode"
            : "other",
  );
}

function modalEl(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(".attest-mcp-modal");
}

function row(serverId: string): HTMLElement {
  return modalEl()!.querySelector<HTMLElement>(`[data-server-id="${serverId}"]`)!;
}

function switchOf(serverId: string): HTMLButtonElement {
  return row(serverId).querySelector<HTMLButtonElement>('[role="switch"]')!;
}

function statusOf(serverId: string): string | null {
  return row(serverId).querySelector(".attest-mcp-chat__status")!.textContent;
}

function selectResearchMode(view: AttestChatView, label: string): void {
  view.contentEl
    .querySelector<HTMLButtonElement>("button.attest-chat__dropdown--research-mode")!
    .click();
  Array.from(document.querySelectorAll<HTMLElement>(".menu-item"))
    .find((item) => item.textContent === label)!
    .click();
}

beforeEach(() => {
  installObsidianDomHelpers();
  takeNotices();
});

afterEach(() => {
  resetDom();
  vi.restoreAllMocks();
});

describe("composer MCP button and chat MCP window", () => {
  it("S1 adds the button between the research mode and the context indicator once a server exists", async () => {
    const harness = createHarness([]);
    const { view, leaf } = await openView(harness);
    expect(mcpButton(view)).toBeNull();

    harness.state.servers = [mcpServerProfile("docs", true)];
    view.redisplay();

    expect(rowOrder(view).filter((name) => name !== "other")).toEqual(["mode", "mcp", "indicator"]);
    expect(count(view)).toBe("1");
    expect(mcpButton(view)!.classList.contains("is-active")).toBe(true);
    expect(mcpButton(view)!.getAttribute("aria-label")).toBe(
      "MCP servers: 1 on in this chat. Open MCP servers",
    );

    mcpButton(view)!.click();
    harness.state.servers = [];
    view.redisplay();
    expect([modalEl(), mcpButton(view)]).toEqual([null, null]);
    await leaf.detach();
  });

  it("S2 keeps the order mode, agents, MCP, indicator and leaves it alone on a repeated update", async () => {
    const harness = createHarness([mcpServerProfile("docs", false)]);
    const { view, leaf } = await openView(harness);

    harness.port.emit(inspectionSnapshot([sessionCard("s1", { status: "running" })]));
    await settle();
    const order = rowOrder(view).filter((name) => name !== "other");
    expect(order).toEqual(["mode", "agents", "mcp", "indicator"]);
    const agents = view.contentEl.querySelector(
      ".attest-chat__agents-button:not(.attest-chat__mcp-button)",
    );

    harness.port.emit(inspectionSnapshot([], { revision: 2, hasAgentRuns: false }));
    await settle();
    expect(rowOrder(view).filter((name) => name !== "other")).toEqual(["mode", "mcp", "indicator"]);
    harness.port.emit(
      inspectionSnapshot([sessionCard("s1", { status: "running" })], { revision: 3 }),
    );
    await settle();
    expect(rowOrder(view).filter((name) => name !== "other")).toEqual(order);
    const moves: MutationRecord[] = [];
    const observer = new MutationObserver((records) => moves.push(...records));
    observer.observe(mcpButton(view)!.parentElement!, { childList: true });
    harness.port.emit(
      inspectionSnapshot([sessionCard("s1", { status: "running" })], { revision: 4 }),
    );
    await settle();
    moves.push(...observer.takeRecords());
    observer.disconnect();
    expect(moves).toEqual([]);
    expect(
      view.contentEl.querySelector(".attest-chat__agents-button:not(.attest-chat__mcp-button)"),
    ).toBe(agents);
    expect(count(view)).toBe("0");
    expect(mcpButton(view)!.classList.contains("is-active")).toBe(false);
    await leaf.detach();
  });

  it("S3 keeps the button with the chat count when the research mode changes", async () => {
    const harness = createHarness(
      [mcpServerProfile("docs", false), mcpServerProfile("web", true)],
      {
        toolsEnabled: false,
      },
    );
    const { view, leaf } = await openView(harness);
    await view.setMcpServerEnabled("docs", true);
    expect(count(view)).toBe("2");
    expect(mcpButton(view)!.classList.contains("is-warning")).toBe(true);
    expect(mcpButton(view)!.getAttribute("aria-label")).toBe(
      "MCP servers: the selected model does not call tools. Open MCP servers",
    );
    mcpButton(view)!.click();
    expect(modalEl()!.querySelector(".attest-mcp-chat__notice--warning")?.textContent).toBe(
      "Model “Model” does not call tools, so MCP is not used in this chat. Choose another model or turn on tools in its profile. The switches below keep working.",
    );
    expect(statusOf("web")).toBe("On · not given to the model · On by default");
    modalEl()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    selectResearchMode(view, "Instant");
    expect(count(view)).toBe("2");

    selectResearchMode(view, "Thinking");
    expect(count(view)).toBe("2");
    await leaf.detach();
  });

  it("S4 switches a server for this chat only and resets the chat to settings", async () => {
    const profiles = [mcpServerProfile("docs", false), mcpServerProfile("web", true)];
    const harness = createHarness(profiles.map((profile) => ({ ...profile })));
    const save = vi.spyOn(harness.manager, "save");
    const { view, leaf } = await openView(harness);
    mcpButton(view)!.click();
    expect(modalEl()?.textContent).toContain("MCP servers of this chat");
    const reset = () => modalEl()!.querySelector<HTMLButtonElement>(".attest-mcp-chat__reset")!;
    expect(reset().disabled).toBe(true);
    expect(reset().textContent).toBe("");
    expect(reset().className).toContain("attest-mcp-chat__icon-button");
    expect(row("docs").querySelector(".attest-mcp-chat__refresh")!.className).toContain(
      "attest-mcp-chat__icon-button",
    );
    expect(
      modalEl()!.querySelector(".attest-mcp-chat__list + .attest-mcp-chat__footer")!.textContent,
    ).toBe("Open MCP settings");

    switchOf("web").click();
    await settle();

    expect(count(view)).toBe("0");
    expect(view.displayedSession?.chatSettings.mcpServerOverrides).toEqual({ web: false });
    expect(save).toHaveBeenCalled();
    expect(harness.state.servers).toEqual(profiles);
    expect(switchOf("web").getAttribute("aria-checked")).toBe("false");
    expect(statusOf("web")).toBe("On by default");
    expect(row("web").textContent).not.toContain("changed in this chat");
    expect(reset().disabled).toBe(false);

    reset().click();
    await settle();
    expect(count(view)).toBe("1");
    expect(view.displayedSession?.chatSettings.mcpServerOverrides).toBeUndefined();
    expect(statusOf("docs")).toBe("Off by default");

    modalEl()!.querySelector<HTMLElement>(".attest-mcp-chat__settings-link")!.click();
    expect(modalEl()).toBeNull();
    expect(harness.openMcpSettings).toHaveBeenCalledTimes(1);
    await leaf.detach();
  });

  it("S13 turns every available server on or off from the master switch in one saved change", async () => {
    const files = readMcpServerProfiles([
      {
        id: "files",
        name: "Files",
        enabledByDefault: false,
        transport: { kind: "stdio", command: "fs", args: [], env: [] },
      },
    ])[0]!;
    const harness = createHarness([
      mcpServerProfile("docs", false),
      mcpServerProfile("web", true),
      files,
    ]);
    Platform.isDesktop = false;
    try {
      const { view, leaf } = await openView(harness);
      const save = vi.spyOn(harness.manager, "save");
      mcpButton(view)!.click();
      const master = () =>
        modalEl()!.querySelector<HTMLButtonElement>('.attest-mcp-chat__master [role="switch"]')!;
      const overrides = () => view.displayedSession?.chatSettings.mcpServerOverrides;
      expect(master().getAttribute("aria-checked")).toBe("mixed");
      expect(modalEl()!.querySelector(".attest-mcp-chat__master")!.textContent).toContain(
        "All servers · 1 of 2 on",
      );
      expect(switchOf("files").disabled).toBe(true);

      master().click();
      await settle();
      expect(overrides()).toEqual({ docs: true });
      expect(master().getAttribute("aria-checked")).toBe("true");
      expect(save).toHaveBeenCalledTimes(1);

      master().click();
      await settle();
      expect(overrides()).toEqual({ web: false });
      expect(master().getAttribute("aria-checked")).toBe("false");
      expect(save).toHaveBeenCalledTimes(2);
      await leaf.detach();
    } finally {
      Platform.isDesktop = true;
    }
  });

  it("S5 checks a server enabled without a catalog and keeps it on when the check fails", async () => {
    const harness = createHarness([mcpServerProfile("docs", false)]);
    const { view, leaf } = await openView(harness);
    mcpButton(view)!.click();

    switchOf("docs").click();
    await settle();
    expect(harness.checks.map((check) => check.serverId)).toEqual(["docs"]);
    expect(statusOf("docs")).toBe("Connecting… · Off by default");

    harness.checks[0]!.finish(true);
    await settle();
    expect(switchOf("docs").getAttribute("aria-checked")).toBe("true");
    expect(statusOf("docs")).toBe(
      "Error: The MCP server is unreachable. Tools are not given to the model. · Off by default",
    );
    expect(mcpButton(view)!.classList.contains("has-error")).toBe(true);
    expect(mcpButton(view)!.getAttribute("aria-label")).toBe(
      "MCP servers: 1 on in this chat, 1 with an error. Open MCP servers",
    );
    await leaf.detach();
  });

  it("S6 shows the next-message hint during a reply and keeps the switch working", async () => {
    const harness = createHarness([mcpServerProfile("docs", true)]);
    const { view, leaf } = await openView(harness);
    const sessionId = view.displayedSession!.sessionId;
    await harness.manager.start(sessionId, {
      question: "Q",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    });
    await settle();
    mcpButton(view)!.click();
    expect(modalEl()!.textContent).toContain(
      "A reply is in progress. Changes apply to the next message.",
    );

    switchOf("docs").click();
    await settle();
    expect(count(view)).toBe("0");
    expect(view.displayedSession?.chatSettings.mcpServerOverrides).toEqual({ docs: false });
    harness.research.end(0);
    await settle();

    mcpButton(view)!.click();
    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__icon-button")[0]!.click();
    await settle();
    harness.state.listGate = new Promise(() => {});
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-action--delete")!.click();
    await settle();
    expect(modalEl()).toBeNull();
    await leaf.detach();
  });

  it("S7 releases the window on close, chat switch and view close, and a late check draws nothing", async () => {
    const harness = createHarness([mcpServerProfile("docs", true)]);
    const probe = await openView(harness);
    const sessionId = harness.manager.listSessions()[0]!.sessionId;
    await probe.leaf.detach();
    harness.manager.update(sessionId, { messages: [askedAt(0)] });
    const { view, leaf } = await openView(harness);
    const baseline = harness.listeners.size;
    mcpButton(view)!.click();
    expect(harness.listeners.size).toBe(baseline + 1);
    row("docs").querySelector<HTMLButtonElement>(".attest-mcp-chat__refresh")!.click();
    await settle();
    const closedRoot = modalEl()!.querySelector(".attest-mcp-chat")!;
    modalEl()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(modalEl()).toBeNull();
    expect(harness.listeners.size).toBe(baseline);

    harness.checks[0]!.finish(true);
    await settle();
    expect([modalEl(), closedRoot.childElementCount]).toEqual([null, 0]);
    expect(mcpButton(view)!.classList.contains("has-error")).toBe(true);

    mcpButton(view)!.click();
    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click();
    await settle();
    expect(modalEl()).toBeNull();
    expect(harness.listeners.size).toBe(baseline);

    mcpButton(view)!.click();
    await leaf.detach();
    expect(modalEl()).toBeNull();
    expect(harness.listeners.size).toBe(0);
  });

  it("S10 lists every tool of a catalog of 25 once the server row is opened", async () => {
    const tools = Array.from({ length: 25 }, (_, index) => `tool_${index}`);
    const harness = createHarness([mcpProfileWithTools("docs", "Docs", tools)]);
    const { view, leaf } = await openView(harness);
    mcpButton(view)!.click();

    row("docs").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();

    expect(row("docs").querySelectorAll(".attest-mcp-chat__item")).toHaveLength(25);
    expect(row("docs").textContent).toContain("Tools · 25");
    await leaf.detach();
  });

  it("S11 opens a server row only on a click on its row, and keeps it open through a catalog check", async () => {
    const harness = createHarness([mcpProfileWithTools("docs", "Docs", ["search"])]);
    const { view, leaf } = await openView(harness);
    mcpButton(view)!.click();
    const expanded = () =>
      row("docs").querySelector("button[aria-expanded]")!.getAttribute("aria-expanded");
    const refresh = () =>
      row("docs").querySelector<HTMLButtonElement>(".attest-mcp-chat__refresh")!.click();

    refresh();
    await settle();
    harness.checks[0]!.finish();
    await settle();
    switchOf("docs").click();
    await settle();
    switchOf("docs").click();
    await settle();
    expect(expanded()).toBe("false");
    row("docs").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    refresh();
    await settle();
    harness.checks[1]!.finish();
    await settle();

    expect(expanded()).toBe("true");
    await leaf.detach();
  });

  it("S9 stores the size of the servers window under its own key, releases its handles on close and has none on mobile", async () => {
    const harness = createHarness([mcpServerProfile("docs", true)]);
    const subAgents = { width: 500, height: 400 };
    harness.app.saveLocalStorage("attest-sub-agents-modal-size", subAgents);
    const { view, leaf } = await openView(harness);
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const resizeListeners = (spy: typeof added) =>
      spy.mock.calls.filter(([type]) => type === "resize").map(([, listener]) => listener);
    mcpButton(view)!.click();
    const handles = () => modalEl()!.querySelectorAll(".attest-sub-agents__resize").length;
    expect(handles()).toBe(3);

    modalEl()!
      .querySelector(".attest-sub-agents__resize--right")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));

    expect([...harness.app.localStorage.keys()].sort()).toEqual([
      "attest-mcp-servers-modal-size",
      "attest-sub-agents-modal-size",
    ]);
    expect(harness.app.loadLocalStorage("attest-sub-agents-modal-size")).toEqual(subAgents);

    const modal = modalEl()!;
    modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(modal.querySelectorAll(".attest-sub-agents__resize")).toHaveLength(0);
    expect(resizeListeners(removed)).toEqual(resizeListeners(added));
    expect(resizeListeners(added)).toHaveLength(1);

    Platform.isMobile = true;
    try {
      mcpButton(view)!.click();
      expect(handles()).toBe(0);
    } finally {
      Platform.isMobile = false;
    }
    await leaf.detach();
  });

  it("S8 shows a check started in one chat view in the button of another", async () => {
    const harness = createHarness([mcpServerProfile("docs", true)]);
    const first = await openView(harness);
    const second = await openView(harness);
    mcpButton(first.view)!.click();
    row("docs").querySelector<HTMLButtonElement>(".attest-mcp-chat__refresh")!.click();
    await settle();

    harness.checks[0]!.finish(true);
    await settle();
    expect(mcpButton(second.view)!.classList.contains("has-error")).toBe(true);
    await first.leaf.detach();
    await second.leaf.detach();
  });
});
