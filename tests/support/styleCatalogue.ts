import { App, Component } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { DEFAULT_SETTINGS } from "@adapters/settings";
import { WebSourceHealthTracker } from "@application/web";
import { RunMetricsView } from "@apps/obsidian/ui/chat/RunMetricsView";
import { createRunStatusLine } from "@apps/obsidian/ui/chat/RunStatusLine";
import { applyTailFade } from "@apps/obsidian/ui/chat/tailFade";
import { renderWorkflowNodes } from "@apps/obsidian/ui/chat/workflowRenderer";
import { WorkflowUiStore } from "@apps/obsidian/ui/chat/workflow/index";
import { renderSubAgentEventContent } from "@apps/obsidian/ui/chat/subAgentEvents";
import type { SubAgentNoticeEntry } from "@core/research";
import { ModalResizeController } from "@apps/obsidian/ui/chat/sub-agents/ModalResizeController";
import { WorkLogView } from "@apps/obsidian/ui/chat/sub-agents/workLog";
import { workItem } from "./subAgentInspection";
import { renderChatWindowActions } from "@apps/obsidian/ui/chat/ChatHeader";
import {
  renderSavedChatsEmptyState,
  renderSavedChatsPopoverContent,
} from "@apps/obsidian/ui/chat/history/SavedChatsPanel";
import {
  renderIndexSearchPanel,
  renderIndexSearchResults,
} from "@apps/obsidian/ui/index/IndexSearchPanel";
import { WebSourcesSection } from "@apps/obsidian/ui/settings/WebSourcesSection";
import { GeneralSettingsSection } from "@apps/obsidian/ui/settings/GeneralSettingsSection";
import { renderGroupHeader, renderSettingRow } from "@apps/obsidian/ui/settings/settingRow";
import { renderSettingsHealth } from "@apps/obsidian/ui/settings/SettingsHealthSummary";
import { RetrievalSettingsSection } from "@apps/obsidian/ui/settings/RetrievalSettingsSection";
import { McpServerProfileModal, McpServersSection } from "@apps/obsidian/ui/settings/mcp";
import { readMcpServerProfiles } from "@core/mcp";
import {
  createMcpButton,
  McpServersController,
  renderMcpApprovalCards,
} from "@apps/obsidian/ui/chat/mcp";
import { WebSourcesManagerModal } from "@apps/obsidian/ui/settings/WebSourcesManagerModal";
import {
  finalizeLastAssistantReasoning,
  interruptLastAssistantProgress,
  type ChainItem,
  type ChatDisplayMessage,
} from "@core/conversation";
import type { ChatSessionStatus } from "@core/chat/chatSession";
import type { RetrievedChunk } from "@core/model";
import { createContainer } from "./domHarness";
import { markdownSource, retrieved } from "./factories";

const searchCall: Extract<ChainItem, { kind: "tool-call" }> = {
  kind: "tool-call",
  id: "search",
  name: "search_web",
  label: "Search the web",
  status: "complete",
  args: { query: "obsidian" },
  resultJson: JSON.stringify({
    value: {
      results: [
        { resultId: "r1", url: "https://alpha.example/a" },
        { resultId: "r2", url: "https://beta.example/b" },
      ],
    },
  }),
};

const pendingFetch: Extract<ChainItem, { kind: "tool-call" }> = {
  kind: "tool-call",
  id: "fetch",
  name: "fetch_web_page",
  label: "Read pages",
  status: "pending",
  args: { resultIds: ["r1", "r2"] },
};

const chunk: RetrievedChunk = retrieved("c1", markdownSource("notes/found.md"), "matched", 0.9);

const t = createTranslator("en").t;

function workflowMessage(chain: ChainItem[], finalizing: boolean): ChatDisplayMessage {
  return {
    role: "assistant",
    content: "Answer",
    createdAt: "2026-01-01T00:00:00.000Z",
    researchProgress: {
      phase: "streaming",
      disclosure: "auto",
      view: "expanded",
      reasoning: { phase: "streaming", segments: [] },
      checkpoints: finalizing
        ? [{ id: "c1", round: 1, content: "Wrapping up", status: "finalizing" }]
        : [],
      chain,
    },
  };
}

function renderWorkflowSurfaces(host: HTMLElement): void {
  const transcript = host.createDiv({ cls: "attest-chat__transcript" });
  const context = {
    app: new App(),
    markdownContext: new Component(),
    isDebugMode: true,
    t,
    onOpenToolOutput: () => {},
  };
  renderWorkflowNodes(
    transcript.createDiv(),
    workflowMessage(
      [
        { kind: "reasoning", segmentId: "s1", content: "Planning the search" },
        searchCall,
        { kind: "reasoning", segmentId: "s2", content: "Reading the results" },
      ],
      false,
    ),
    context,
  );
  renderWorkflowNodes(
    transcript.createDiv(),
    workflowMessage([searchCall, pendingFetch], false),
    context,
  );
  renderWorkflowNodes(transcript.createDiv(), workflowMessage([searchCall], true), context);
  renderWorkflowNodes(
    transcript.createDiv(),
    workflowMessage(
      [
        {
          ...pendingFetch,
          status: "complete",
          fetchTargets: ["alpha.example", "beta.example"],
          resultJson: JSON.stringify({ pages: [{ ok: true }, { ok: false }] }),
        },
      ],
      false,
    ),
    context,
  );
  const [interrupted] = interruptLastAssistantProgress([
    workflowMessage([{ ...searchCall, durationMs: 1234 }, pendingFetch], false),
  ]);
  renderWorkflowNodes(transcript.createDiv(), interrupted!, context);
  renderFoldedRunSurfaces(transcript, context);
}

function renderFoldedRunSurfaces(
  transcript: HTMLElement,
  base: Parameters<typeof renderWorkflowNodes>[2],
): void {
  const uiStore = new WorkflowUiStore();
  const context = { ...base, uiStore, foldFinished: true };
  const [finished] = finalizeLastAssistantReasoning([
    {
      ...workflowMessage([searchCall, { ...pendingFetch, status: "failed" }], false),
      id: "folded",
    },
  ]);
  renderWorkflowNodes(transcript.createDiv(), finished!, context);
  uiStore.setExpanded("folded", true);
  renderWorkflowNodes(transcript.createDiv(), finished!, context);
}

function renderSubAgentEventSurfaces(host: HTMLElement): void {
  const notice = (kind: SubAgentNoticeEntry["kind"], extra: Partial<SubAgentNoticeEntry> = {}) => ({
    eventKey: `notice:${kind}`,
    parentRunId: "p1",
    description: "Find sources",
    createdAt: "2026-01-01T00:00:00.000Z",
    sessionId: "s1",
    runId: "r1",
    sequence: 2,
    kind,
    ...extra,
  });
  const options = { t, onOpenSubAgentSession: () => {} };
  const created = notice("created");
  renderSubAgentEventContent(
    host.createDiv(),
    {
      kind: "agent-dispatch",
      sequence: 1,
      dispatch: {
        eventKey: "dispatch",
        sessionId: "s1",
        runId: "r1",
        parentRunId: "p1",
        body: "Find sources ".repeat(40),
        createdAt: created.createdAt,
        commandKind: "initial",
        attempt: 1,
        sequence: 1,
      },
      title: "Find sources",
      status: "finished",
      durationMs: 12_000,
      created,
    },
    options,
  );
  renderSubAgentEventContent(
    host.createDiv(),
    {
      kind: "agent-notice",
      sequence: 2,
      notice: notice("finished", {
        durationMs: 12_000,
        modelLabel: "Model",
        replyExcerpt: `## Head\n**bold** \`code\` [subagent:import-${"ab12cd34".repeat(4)}:1]\n- item`,
      }),
    },
    options,
  );
}

function renderIndexSearchSurfaces(host: HTMLElement): void {
  const panelHost = host.createDiv();
  renderIndexSearchPanel(panelHost, {
    profiles: [{ id: "ready", name: "Ready", isIndexed: true }],
    selectedProfileId: "ready",
    results: [chunk],
    error: null,
    warning: "Embedder is missing.",
    isSearchBlocked: true,
    isSearching: false,
    t,
    onSubmit: () => {},
    onOpenResult: () => {},
  });
  renderIndexSearchResults(host.createDiv(), {
    results: [],
    error: "Search failed.",
    warning: null,
    isSearching: false,
    t,
    onOpenResult: () => {},
  });
}

function renderSavedChatSurfaces(host: HTMLElement): void {
  const savedChats = [
    {
      id: "a",
      title: "First chat",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messageCount: 4,
      isFavorite: true,
      unreadCompletion: false,
    },
    {
      id: "b",
      title: "Second chat",
      updatedAt: "2026-01-02T00:00:00.000Z",
      messageCount: 2,
      isFavorite: false,
      unreadCompletion: true,
    },
  ];
  const getChatStatus = (id: string): ChatSessionStatus => (id === "a" ? "running" : "completed");
  renderSavedChatsEmptyState(host.createDiv(), {
    savedChats,
    t,
    onOpenChat: () => {},
    onViewAll: () => {},
    onToggleFavorite: () => {},
    onRenameChat: () => {},
    onDeleteChat: () => {},
    getChatStatus,
    onStopChat: () => {},
  });
  for (const activeTab of ["history", "favorites"] as const) {
    renderSavedChatsPopoverContent(host.createDiv({ cls: "attest-chat__history-popover" }), {
      savedChats,
      currentChatId: "a",
      searchQuery: "",
      activeTab,
      t,
      onSearchQueryChange: () => {},
      onTabChange: () => {},
      onOpenChat: () => {},
      onToggleFavorite: () => {},
      onRenameChat: () => {},
      onDeleteChat: () => {},
      getChatStatus,
      onStopChat: () => {},
    });
  }
  renderChatWindowActions(host.createDiv({ cls: "attest-chat__toolbar" }), {
    activePanel: "chat",
    hasCompletedAnswer: true,
    hasMessages: true,
    isDebugMode: true,
    historyActivity: { runningCount: 2, unreadCompletedCount: 1 },
    t,
    onPanelChange: () => {},
    onOpenHistory: () => {},
    onOpenSources: () => {},
    onOpenDiagnostics: () => {},
    onNewChat: () => {},
  });
}

function renderSettingsSurfaces(host: HTMLElement): void {
  renderGroupHeader(host, {
    title: "Profiles",
    action: { label: "Add profile", onClick: () => {} },
  });
  renderSettingRow(host, {
    t,
    name: "Provider",
    badge: { label: "Default" },
    status: { kind: "ok", text: "Reachable" },
  });
  renderSettingRow(host, {
    t,
    name: "Index",
    status: { kind: "ok", text: "Indexing · 12/40 files", animated: true },
  });

  renderSettingsHealth(
    host,
    {
      headline: { kind: "warn", text: "Needs attention: 1" },
      counts: "Servers: 1 · Chat models: 1",
      issues: [
        {
          id: "chat:a",
          kind: "warn",
          title: "Chat",
          detail: "Tools support: Not tested",
          actionLabel: "Test",
          action: { kind: "test-model", profileId: "a" },
        },
      ],
    },
    { t, onAction: () => {} },
  );

  for (const hasActiveChatModel of [false, true]) {
    new RetrievalSettingsSection({
      app: new App(),
      t,
      settings: structuredClone(DEFAULT_SETTINGS),
      hasActiveChatModel,
      saveSettings: async () => {},
      requestRedisplay: () => {},
    }).render(host.createDiv());
  }
  const webHealth = new WebSourceHealthTracker();
  new WebSourcesSection({
    app: new App(),
    t,
    getSettings: () => structuredClone(DEFAULT_SETTINGS),
    saveSettings: async () => {},
    requestRedisplay: () => {},
    getSourceIssue: (id) => webHealth.getIssue(id),
    resetSourceIssue: (id) => webHealth.reset(id),
  }).render(host.createDiv());
  renderWebSourcesManager(host);
  new GeneralSettingsSection({
    t,
    deleteAllChats: () => {},
    getSystemPromptAdditions: () => "",
    setSystemPromptAdditions: () => {},
    isDebugMode: () => true,
    setDebugMode: () => {},
    getResearchExportFolder: () => "Attest/Research",
    setResearchExportFolder: () => {},
    saveSettings: async () => {},
    refreshChatViews: () => {},
  }).render(host.createDiv());
}

function renderMcpSettingsSurfaces(host: HTMLElement): void {
  const mcpServers = readMcpServerProfiles([
    {
      id: "http",
      name: "Tracker",
      transport: {
        kind: "streamable-http",
        url: "http://tracker.example/mcp",
        headers: [{ name: "Authorization", value: "Bearer token", secret: true }],
      },
    },
    {
      id: "stdio",
      name: "Files",
      transport: { kind: "stdio", command: "npx", args: ["-y"], env: [] },
    },
  ]);
  new McpServersSection({
    app: new App(),
    t,
    settings: { ...structuredClone(DEFAULT_SETTINGS), mcpServers },
    desktop: false,
    checks: { check: () => new Promise(() => {}), isChecking: () => false },
    saveSettings: async () => {},
    requestRedisplay: () => {},
  }).render(host.createDiv());
  renderMcpCatalogSurfaces(host);
  for (const profile of mcpServers) {
    const modal = new McpServerProfileModal(new App(), {
      t,
      desktop: false,
      profile,
      profiles: mcpServers,
      onSave: async () => {},
    });
    modal.open();
    host.appendChild(modal.containerEl);
  }
}

function renderMcpCatalogSurfaces(host: HTMLElement): void {
  const tools = Array.from({ length: 51 }, (_, index) => ({
    name: `tool_${index}`,
    title: "Tool",
    description: "d".repeat(index === 0 ? 400 : 10),
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    annotations: { readOnlyHint: index === 1, destructiveHint: index === 2 },
  }));
  const [profile] = readMcpServerProfiles([
    {
      id: "catalog",
      name: "Catalog",
      transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      modelAccess: { deniedTools: ["tool_2"] },
      catalogStale: true,
      lastCheckError: { code: "mcp-unauthorized", message: "rejected", at: "" },
      catalog: {
        protocolVersion: "2025-11-25",
        serverInfo: { name: "tracker", version: "1.0.0" },
        instructions: "Search first.",
        supports: { tools: true, prompts: true, resources: true },
        tools,
        prompts: [{ name: "triage", arguments: [{ name: "issue", required: true }] }],
        resources: [{ uri: "tracker://a", name: "a", mimeType: "text/plain", size: 10 }],
        truncated: true,
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ]);
  const open = (client?: { inspect: () => Promise<never> }) => {
    const modal = new McpServerProfileModal(new App(), {
      t,
      desktop: true,
      profile,
      profiles: [profile],
      ...(client ? { client } : {}),
      onSave: async () => {},
    });
    modal.open();
    host.appendChild(modal.containerEl);
    return modal.containerEl;
  };
  open().querySelector<HTMLElement>(".attest-mcp-catalog__row.is-expandable")?.click();
  for (const kind of ["prompt", "resource"]) {
    open().querySelector<HTMLButtonElement>(`[data-kind="${kind}"]`)?.click();
  }
  open({ inspect: () => new Promise<never>(() => {}) })
    .querySelector<HTMLButtonElement>(".attest-mcp-catalog__check")
    ?.click();
  open().querySelectorAll<HTMLElement>(".attest-mcp-catalog__row.is-expandable")[1]?.click();
}

function renderMcpChatSurfaces(host: HTMLElement): void {
  for (const state of [
    { enabledCount: 0, errorCount: 0, modelToolless: false },
    { enabledCount: 2, errorCount: 1, modelToolless: true },
  ]) {
    const button = createMcpButton(document, t, () => {});
    button.update(state);
    host.appendChild(button.buttonEl);
  }
  const [tracker, files] = readMcpServerProfiles([
    {
      id: "tracker",
      name: "Tracker",
      enabledByDefault: true,
      transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      modelAccess: { deniedTools: ["tool_0"] },
      catalog: {
        protocolVersion: "2025-11-25",
        serverInfo: { name: "tracker" },
        supports: { tools: true, prompts: true, resources: true },
        tools: Array.from({ length: 11 }, (_, index) => ({
          name: `tool_${index}`,
          description: "Finds issues",
          inputSchema: { type: "object" },
        })),
        prompts: [{ name: "triage", arguments: [] }],
        resources: [{ uri: "tracker://labels", name: "labels.md" }],
        truncated: false,
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    {
      id: "files",
      name: "Files",
      transport: { kind: "stdio", command: "npx", args: [], env: [] },
    },
  ]);
  const chatHost = host.createDiv({ cls: "attest-mcp-modal" });
  new McpServersController({
    t,
    desktop: false,
    checks: { subscribe: () => () => {}, isChecking: () => false },
    getServers: () => [
      { profile: tracker!, enabled: true, overridden: false },
      { profile: files!, enabled: true, overridden: true },
    ],
    isRunning: () => true,
    getToollessModelName: () => "Gemma",
    setServerEnabled: async () => {},
    checkServer: async () => {},
    setServersEnabled: async () => {},
    resetServers: async () => {},
    openSettings: () => {},
    requestClose: () => {},
    onServersChanged: () => {},
  }).mount(chatHost);
  chatHost.querySelector<HTMLButtonElement>("button.attest-mcp-chat__select")?.click();
  chatHost
    .querySelector<HTMLButtonElement>(".attest-mcp-chat__item button.attest-mcp-chat__select")
    ?.click();
}

function renderMcpApprovalSurfaces(host: HTMLElement): void {
  const request = {
    chatSessionId: "s1",
    callId: "c1",
    serverId: "tracker",
    serverName: "Tracker",
    itemKind: "tool" as const,
    itemName: "create_issue",
    itemTitle: "Create issue",
    arguments: { title: "x".repeat(400) },
    readOnly: false,
    destructive: false,
  };
  renderMcpApprovalCards(host.createDiv({ cls: "attest-chat__mcp-approvals" }), {
    t: createTranslator("en").t,
    pending: [
      { id: "a", request },
      { id: "b", request: { ...request, readOnly: true } },
      { id: "c", request: { ...request, itemKind: "resource", destructive: true } },
    ],
    onResolve: () => {},
  });
}

function renderWebSourcesManager(host: HTMLElement): void {
  const modal = new WebSourcesManagerModal(new App(), {
    app: new App(),
    t,
    getSettings: () => structuredClone(DEFAULT_SETTINGS),
    saveSettings: async () => {},
    requestRedisplay: () => {},
    getSourceIssue: () => undefined,
    resetSourceIssue: () => {},
  });
  modal.open();
  host.appendChild(modal.containerEl);
}

function renderSubAgentModalSurfaces(host: HTMLElement): void {
  const t = createTranslator("en").t;
  const store = { loadLocalStorage: () => null, saveLocalStorage: () => {} };
  new ModalResizeController(host.createDiv(), store, t, "size").attach();
  new WorkLogView(host.createDiv(), {
    app: new App(),
    markdownContext: new Component(),
    t,
  }).render({
    sessionId: "s1",
    items: [workItem("w1", "run-1", 1)],
    selectedRunId: "run-1",
    debug: false,
  });
}

function renderAnswerTailSurface(host: HTMLElement): void {
  applyTailFade(host.createEl("p", { text: "A streamed answer" }), { tail: 4, offset: 0 });
}

function renderStatusLineSurfaces(host: HTMLElement): RunMetricsView {
  const t = createTranslator("en").t;
  const line = createRunStatusLine(host.createDiv());
  line.update({
    state: { kind: "running", label: "thinking", detail: null },
    texts: { label: "Thinking", detail: "" },
    context: { percent: 90, level: "crit", title: "Context window" },
  });
  line.setNotice(null);
  const metrics = new RunMetricsView(line.metricsEl, { locale: () => "en", t, getChars: () => 0 });
  metrics.update({
    running: false,
    metrics: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 50, requests: 1 },
    round: { round: 29, limit: 30, lastInputTokens: 10, lastOutputTokens: 5 },
    finalUsage: undefined,
    metricsRevision: 1,
  });
  return metrics;
}

/**
 * Renders the UI surfaces whose stylesheets this repository ships and returns
 * every CSS class the renderers applied. New classes added inside these
 * renderers are picked up without editing the catalogue.
 */
export function renderStyleCatalogue(): Set<string> {
  const host = createContainer();
  renderWorkflowSurfaces(host);
  renderSubAgentEventSurfaces(host);
  renderSubAgentModalSurfaces(host);
  renderIndexSearchSurfaces(host);
  renderSavedChatSurfaces(host);
  renderSettingsSurfaces(host);
  renderMcpSettingsSurfaces(host);
  renderMcpChatSurfaces(host);
  renderMcpApprovalSurfaces(host);
  renderAnswerTailSurface(host);
  const metricsView = renderStatusLineSurfaces(host);

  const applied = new Set<string>();
  for (const el of Array.from(host.querySelectorAll("*"))) {
    el.classList.forEach((name) => applied.add(name));
  }
  metricsView.dispose();
  return applied;
}
