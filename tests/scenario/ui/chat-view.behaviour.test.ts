// @vitest-environment happy-dom

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { MemoryFileSystem } from "../../support/memoryFileSystem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, TFile, View, WorkspaceLeaf, takeNotices } from "../../support/obsidian";
import type { WorkspaceLeaf as ObsidianWorkspaceLeaf } from "obsidian";

import {
  ATTEST_CHAT_VIEW_TYPE,
  AttestChatView,
  openExternalUrlWithAnchor,
  type AttestChatViewServices,
} from "@apps/obsidian/ui/chat/AttestChatView";
import { createTranslator } from "@adapters/i18n";
import type { ChainItem, ChatDisplayMessage } from "@core/conversation";
import type { SavedChat, SavedChatSummary } from "@core/chat/savedChat";
import type { Citation } from "@core/model";
import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchService } from "@application/use-cases/research";
import type { ResearchAnswer } from "@core/answer";
import {
  advanceTime,
  installObsidianDomHelpers,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { createTestSessionManager, gatedResearch } from "../../support/chatSessions";
import { mcpWebSource, metricsArtifact } from "../../support/factories";
import {
  finishedReport,
  pausedResearch,
  pendingResearch,
  proposingResearch,
  researchBranch,
  researchPlan,
} from "../../support/deepResearch";
import type { ChatTranscriptOptions } from "@apps/obsidian/ui/chat/ChatTranscript";
import {
  applyDecision,
  deepResearchRejected,
  MAX_RESEARCH_TEXT_CHARS,
  nextResearchSection,
  presetLimits,
  withPlanForReview,
  type ResearchState,
} from "@core/research/deepResearch";
import { eventually, settle } from "../../support/async";
import { deferred } from "../../support/subAgentSessions";
import { fakeChatWebPages } from "../../support/chatWebPagesFake";
import { mcpProfileWithTools, mcpServerProfile } from "../../support/mcpProfiles";
import { createChatSessionManager } from "@apps/obsidian/composition/chatSessionFactory";
import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";

const searchWeb: ChainItem = {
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

const pendingFetch: ChainItem = {
  kind: "tool-call",
  id: "fetch",
  name: "fetch_web_page",
  label: "Read pages",
  status: "pending",
  args: { resultIds: ["r1", "r2"] },
};

const streamingAssistant: ChatDisplayMessage = {
  role: "assistant",
  content: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  researchProgress: {
    phase: "streaming",
    disclosure: "auto",
    view: "expanded",
    reasoning: { phase: "complete", segments: [] },
    checkpoints: [],
    chain: [searchWeb, pendingFetch],
  },
};

const summary: SavedChatSummary = {
  id: "chat-1",
  title: "Pending fetch",
  updatedAt: "2026-01-01T00:00:00.000Z",
  messageCount: 2,
  isFavorite: false,
  unreadCompletion: false,
};

const savedChat: SavedChat = {
  schemaVersion: 4,
  id: summary.id,
  title: summary.title,
  createdAt: summary.updatedAt,
  updatedAt: summary.updatedAt,
  messages: [{ role: "user", content: "Find sources", createdAt: summary.updatedAt }],
  lastAnswer: null,
  attachedContextPaths: [],
  chatSettings: { chatModelProfileId: "model", indexProfileId: "index", searchMode: "indexOnly" },
  sourceRegistry: { sources: [] },
  unreadCompletion: false,
};

const completedAnswer: ResearchAnswer = {
  question: "What matters?",
  answer: "The completed answer",
  citations: [],
  followUpQuestions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};

function createServices(overrides: Partial<AttestChatViewServices> = {}) {
  const partial = { ...overrides };
  const sessions =
    partial.sessions ??
    createTestSessionManager({
      createResearchService: (settings) =>
        services.createResearchService(
          settings.chatModelProfileId,
          settings.indexProfileId,
          settings.searchMode,
        ),
    }).manager;
  const services: AttestChatViewServices = {
    createResearchService: () => {
      throw new Error("The test must not start a research run.");
    },
    isWebSearchEnabled: () => true,
    getChatModel: () => "model",
    getAvailableChatModels: () => ["model"],
    getChatModelProfiles: () => [{ id: "model", name: "Model" }],
    getDefaultChatModelProfileId: () => "model",
    getDefaultIndexProfileId: () => "index",
    getDefaultSearchMode: () => "indexOnly",
    getDefaultResearchMode: () => "instant",
    getMcpServers: () => [],
    checkMcpServer: async () => {},
    openMcpSettings: () => {},
    getIndexProfiles: () => [{ id: "index", name: "Index", isIndexed: true }],
    getChatSourcesStatus: () => ({
      web: { kind: "off" },
      vault: { searched: true, indexName: "Index" },
    }),
    hasUsableIndex: () => true,
    getIndexSearchEmbedderWarning: () => undefined,
    openIndexSettings: () => {},
    openSetup: () => {},
    searchIndex: async () => ({ chunks: [] }),
    sessions,
    listSavedChats: async () => [summary],
    loadSavedChat: async () => savedChat,
    renameSavedChat: async () => {},
    setSavedChatFavorite: async () => {},
    getTranslator: () => createTranslator("en"),
    isDebugMode: () => true,
    shouldIncludeActiveFileContext: () => false,
    ...partial,
  };
  return services;
}

async function openView(overrides: Partial<AttestChatViewServices> = {}) {
  const app = new App();
  const workspace = app.workspace;
  const services = createServices(overrides);
  workspace.registerViewFactory(
    ATTEST_CHAT_VIEW_TYPE,
    (leaf) =>
      new AttestChatView(leaf as unknown as ObsidianWorkspaceLeaf, services) as unknown as View,
  );
  const leaf: WorkspaceLeaf = workspace.createLeaf();
  await leaf.setViewState({ type: ATTEST_CHAT_VIEW_TYPE });
  const view = leaf.view as unknown as AttestChatView;
  return { app, workspace, leaf, view, services };
}

function panelState(view: AttestChatView) {
  const root = view.contentEl;
  const chatPanel = root.querySelector<HTMLElement>(".attest-chat__panel");
  const indexPanel = root.querySelector<HTMLElement>(".attest-index-search");
  return {
    chatHidden: chatPanel?.classList.contains("is-hidden") ?? null,
    indexPresent: indexPanel !== null,
    indexHidden: indexPanel?.classList.contains("is-hidden") ?? null,
    selectedTabs: Array.from(
      root.querySelectorAll('.attest-chat__tab[aria-selected="true"]'),
      (tab) => tab.textContent,
    ),
  };
}

function tab(view: AttestChatView, label: string): HTMLButtonElement {
  const found = Array.from(
    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__tab"),
  ).find((button) => button.textContent === label);
  if (!found) throw new Error(`No "${label}" tab is rendered.`);
  return found;
}

function openCitation(view: AttestChatView, citation: Citation): Promise<void> {
  return (
    view as unknown as {
      openCitation(citation: Citation): Promise<void>;
    }
  ).openCitation(citation);
}

beforeEach(() => {
  installObsidianDomHelpers();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
});

afterEach(() => {
  restoreDomTimers();
  resetDom();
  vi.restoreAllMocks();
});

describe("chat view panel selection", () => {
  it("renders both panels in debug mode with chat selected", async () => {
    const { view, leaf } = await openView();

    expect(panelState(view)).toEqual({
      chatHidden: false,
      indexPresent: true,
      indexHidden: true,
      selectedTabs: ["Chat"],
    });
    await leaf.detach();
  });

  it("switches to the index search panel when its tab is activated", async () => {
    const { view, leaf } = await openView();

    tab(view, "Index search").click();

    expect(panelState(view)).toEqual({
      chatHidden: true,
      indexPresent: true,
      indexHidden: false,
      selectedTabs: ["Index search"],
    });

    tab(view, "Chat").click();
    expect(panelState(view).chatHidden).toBe(false);
    await leaf.detach();
  });

  it("hides the tabs and the index search panel outside debug mode", async () => {
    const { view, leaf } = await openView({ isDebugMode: () => false });

    expect(view.contentEl.querySelectorAll(".attest-chat__tab")).toHaveLength(0);
    expect(panelState(view)).toEqual({
      chatHidden: false,
      indexPresent: false,
      indexHidden: null,
      selectedTabs: [],
    });
    await leaf.detach();
  });

  it("falls back to the chat panel when debug mode is turned off while index search is open", async () => {
    let debugMode = true;
    const { view, leaf } = await openView({ isDebugMode: () => debugMode });

    tab(view, "Index search").click();
    expect(panelState(view).chatHidden).toBe(true);

    debugMode = false;
    view.redisplay();

    expect(panelState(view)).toEqual({
      chatHidden: false,
      indexPresent: false,
      indexHidden: null,
      selectedTabs: [],
    });
    await leaf.detach();
  });
});

describe("chat diagnostic report action", () => {
  const reportButton = (view: AttestChatView) =>
    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="Open diagnostic report"]');

  it("appears only in debug mode with messages and opens the report of the chat", async () => {
    const debug = await openView();
    expect(reportButton(debug.view)).toBeNull();

    debug.view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => expect(reportButton(debug.view)).not.toBeNull());
    reportButton(debug.view)!.click();

    const readable = document.querySelector(".attest-chat__diagnostic-readable");
    expect(readable?.textContent).toContain("Find sources");
    await debug.leaf.detach();
    expect(document.querySelector(".attest-chat__diagnostic-readable")).toBeNull();

    const plain = await openView({ isDebugMode: () => false });
    plain.view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() =>
      expect(plain.view.contentEl.querySelector('[aria-label="New chat"]')).not.toBeNull(),
    );
    expect(reportButton(plain.view)).toBeNull();
    await plain.leaf.detach();
  });
});

describe("chat diagnostic journal from the chat view", () => {
  it("journals the compaction a /compact command performs in a debug-mode chat", async () => {
    const { manager: sessions } = createTestSessionManager({ persistDiagnostics: true });
    const { view, leaf } = await openView({
      sessions,
      createResearchService: () =>
        ({
          summarizeChatHistoryForCompaction: async () => ({
            userGoals: ["Keep the decision"],
            decisions: [],
            unresolvedQuestions: [],
            citedSourcesAlreadyUsed: [],
          }),
        }) as unknown as ResearchService,
    });
    const session = view.displayedSession!;
    const at = "2026-01-01T00:00:00.000Z";
    sessions.update(session.sessionId, {
      messages: [
        { role: "user", content: "Old goal", createdAt: at },
        { role: "assistant", content: "Old answer", createdAt: at },
        { role: "user", content: "Middle question", createdAt: at },
        { role: "assistant", content: "Middle answer", createdAt: at },
        { role: "user", content: "Recent question", createdAt: at },
        { role: "assistant", content: "Recent answer", createdAt: at },
      ],
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;

    input.value = "/compact";
    input.dispatchEvent(new Event("input"));
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();

    await eventually(() =>
      expect(session.diagnosticJournal.entries.map((entry) => entry.kind)).toEqual([
        "baseline",
        "history.compacted",
      ]),
    );
    expect(session.diagnosticJournal.entries[1]).toMatchObject({
      compactedCount: 2,
      automatic: false,
    });
    await leaf.detach();
  });
});

describe("conversation sources action", () => {
  function sourcesButton(view: AttestChatView): HTMLButtonElement | null {
    return view.contentEl.querySelector<HTMLButtonElement>('[aria-label="Conversation sources"]');
  }

  it("does not render before the chat has a completed answer", async () => {
    const { view, leaf } = await openView();

    expect(sourcesButton(view)).toBeNull();
    await leaf.detach();
  });

  it("appears as soon as the first answer completes", async () => {
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: async function* answer() {
            yield { type: "complete" as const, answer: completedAnswer };
          },
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = completedAnswer.question;
    input.dispatchEvent(new Event("input"));

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();

    await eventually(() => expect(sourcesButton(view)).not.toBeNull());
    await leaf.detach();
  });

  it("restores the action for a saved chat and hides it again for a new chat", async () => {
    const completedChat: SavedChat = {
      ...savedChat,
      messages: [
        ...savedChat.messages,
        {
          role: "assistant",
          content: completedAnswer.answer,
          createdAt: completedAnswer.createdAt,
          answer: completedAnswer,
        },
      ],
      lastAnswer: completedAnswer,
    };
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(completedChat);
    const { view, leaf } = await openView({ sessions, loadSavedChat: async () => completedChat });

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => expect(sourcesButton(view)).not.toBeNull());

    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')?.click();
    await eventually(() => expect(sourcesButton(view)).toBeNull());
    await leaf.detach();
  });

  it("stays hidden when a turn is interrupted before producing an answer", async () => {
    const pending = new Promise<void>(() => {});
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: async function* answer() {
            yield { type: "delta" as const, content: "Partial" };
            await pending;
          },
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = "Question";
    input.dispatchEvent(new Event("input"));

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();

    await eventually(() => expect(view.contentEl.textContent).toContain("Partial"));
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();
    await eventually(() =>
      expect(
        view.contentEl.querySelector(".attest-chat__message")?.getAttribute("data-status"),
      ).not.toBe("streaming"),
    );
    expect(sourcesButton(view)).toBeNull();
    await leaf.detach();
  });

  it("stays hidden when the first turn fails", async () => {
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: async function* answer() {
            throw new Error("failed");
          },
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = "Question";
    input.dispatchEvent(new Event("input"));

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();

    await eventually(() => expect(takeNotices()).toHaveLength(1));
    expect(sourcesButton(view)).toBeNull();
    await leaf.detach();
  });

  it("remains visible during a later turn after one answer completed", async () => {
    const pending = new Promise<void>(() => {});
    let turn = 0;
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: async function* answer() {
            turn += 1;
            if (turn === 1) {
              yield { type: "complete" as const, answer: completedAnswer };
              return;
            }
            await pending;
          },
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = "First";
    input.dispatchEvent(new Event("input"));
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();
    await eventually(() => expect(sourcesButton(view)).not.toBeNull());

    input.value = "Second";
    input.dispatchEvent(new Event("input"));
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.click();

    await eventually(() => expect(turn).toBe(2));
    expect(sourcesButton(view)).not.toBeNull();
    await leaf.detach();
  });

  it("stays hidden for a saved chat without a completed answer", async () => {
    const { view, leaf } = await openView({ loadSavedChat: async () => savedChat });

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();

    await eventually(() =>
      expect(view.contentEl.querySelector(".attest-chat__message-text")?.textContent).toBe(
        "Find sources",
      ),
    );
    expect(sourcesButton(view)).toBeNull();
    await leaf.detach();
  });
});

describe("chat command actions", () => {
  it("attaches the active note and focuses the composer without submitting", async () => {
    const { app, view, leaf } = await openView();
    app.vault.setFiles([new TFile("Notes/Current.md")]);

    await view.runCommand({ contextPaths: ["Notes/Current.md"], submit: false });

    expect(view.contentEl.querySelector(".attest-chat__attachment")?.getAttribute("title")).toBe(
      "Notes/Current.md",
    );
    expect(document.activeElement).toBe(
      view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input"),
    );
    await leaf.detach();
  });

  it("submits a prepared command with its explicit context and search mode", async () => {
    let request: ResearchRequest | undefined;
    const { app, view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: (nextRequest: ResearchRequest) => {
            request = nextRequest;
            return (async function* answer() {
              yield { type: "complete" as const, answer: completedAnswer };
            })();
          },
        }) as unknown as ResearchService,
    });
    app.vault.setFiles([new TFile("Notes/Current.md")]);

    await view.runCommand({
      contextPaths: ["Notes/Current.md"],
      question: "Find related notes",
      searchMode: "indexOnly",
      submit: true,
    });

    expect(request).toMatchObject({
      question: "Find related notes",
      searchMode: "indexOnly",
      contextPaths: ["Notes/Current.md"],
    });
    await leaf.detach();
  });

  it("persists attached command context for an existing saved chat", async () => {
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(savedChat);
    const saveChat = vi.spyOn(repository, "commitChatDocument");
    const { app, view, leaf } = await openView({ sessions });
    app.vault.setFiles([new TFile("Notes/Current.md")]);
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() =>
      expect(view.contentEl.querySelector(".attest-chat__message-text")?.textContent).toBe(
        "Find sources",
      ),
    );

    await view.runCommand({ contextPaths: ["Notes/Current.md"], submit: false });

    expect(saveChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: savedChat.id,
        chat: expect.objectContaining({ attachedContextPaths: ["Notes/Current.md"] }),
      }),
    );
    await leaf.detach();
  });

  it("serializes concurrent command actions without mixing their request state", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const requests: ResearchRequest[] = [];
    const { app, view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: (request: ResearchRequest) => {
            requests.push(request);
            return (async function* answer() {
              if (requests.length === 1) await firstGate;
              yield { type: "complete" as const, answer: completedAnswer };
            })();
          },
        }) as unknown as ResearchService,
    });
    app.vault.setFiles([new TFile("Notes/First.md"), new TFile("Notes/Second.md")]);

    const first = view.runCommand({
      contextPaths: ["Notes/First.md"],
      question: "Find related notes",
      searchMode: "indexOnly",
      submit: true,
    });
    const second = view.runCommand({
      contextPaths: ["Notes/Second.md"],
      question: "Summarize note",
      searchMode: "none",
      submit: true,
    });

    await eventually(() => expect(requests).toHaveLength(2));
    expect(requests[0]).toMatchObject({
      question: "Find related notes",
      searchMode: "indexOnly",
      contextPaths: ["Notes/First.md"],
    });
    expect(requests[1]).toMatchObject({
      question: "Summarize note",
      searchMode: "none",
      contextPaths: ["Notes/Second.md"],
    });

    releaseFirst();
    await Promise.all([first, second]);
    await leaf.detach();
  });
});

describe("chat view transcript disposal", () => {
  async function openWithPendingFetch() {
    const opened = await openView({
      loadSavedChat: async () => ({
        ...savedChat,
        messages: [...savedChat.messages, streamingAssistant],
      }),
    });
    opened.view.contentEl.querySelector<HTMLElement>(".attest-chat__saved-open")?.click();
    await eventually(() => {
      if (!opened.view.contentEl.querySelector(".attest-chat__tool-card--loading")) {
        throw new Error("The pending fetch cards were not rendered yet.");
      }
    });
    return opened;
  }

  it("closes a view with pending fetch cards without leaving a timer", async () => {
    const { view, leaf } = await openWithPendingFetch();
    useDomFakeTimers();
    view.redisplay();

    expect(pendingTimerCount()).toBe(0);

    await leaf.detach();

    expect(pendingTimerCount()).toBe(0);
  });

  it("redisplays pending cards without creating a transcript timer", async () => {
    const { view, leaf } = await openWithPendingFetch();
    useDomFakeTimers();
    view.redisplay();
    await advanceTime(1_000);
    view.redisplay();

    expect(pendingTimerCount()).toBe(0);

    await leaf.detach();
  });

  it("keeps the timeline in place while answer text arrives in separate frames", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    const gates = [deferred<void>(), deferred<void>()];
    const end = deferred<void>();
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: () =>
            (async function* streamingAnswer() {
              yield { type: "reasoning", segmentId: "r1", content: "Weighing the plan." };
              for (const gate of gates) {
                yield { type: "delta", content: "word ".repeat(60) };
                await gate.promise;
              }
              await end.promise;
            })(),
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input");
    input!.value = "Stream a long answer";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    view.contentEl
      .querySelector<HTMLFormElement>(".attest-chat__form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    const timeline = () =>
      view.contentEl.querySelector<HTMLElement>(".attest-chat__research-progress-host");
    const shown = () =>
      view.contentEl.querySelector(".attest-chat__answer-content")?.textContent?.length ?? 0;
    await eventually(() => expect(shown()).toBeGreaterThan(0));
    const node = timeline()?.firstElementChild;
    expect(node).toBeTruthy();

    for (const gate of gates) {
      const before = shown();
      gate.resolve();
      await eventually(() => expect(shown()).toBeGreaterThan(before + 20));
      expect(timeline()?.firstElementChild).toBe(node);
    }
    end.resolve();
    await leaf.detach();
  });

  it("keeps an active research request alive when the view closes", async () => {
    let request: ResearchRequest | undefined;
    const { view, leaf } = await openView({
      createResearchService: () =>
        ({
          answer: (nextRequest: ResearchRequest) => {
            request = nextRequest;
            return (async function* pendingAnswer() {
              await new Promise<void>((_resolve, reject) => {
                nextRequest.signal?.addEventListener(
                  "abort",
                  () => reject(nextRequest.signal?.reason),
                  { once: true },
                );
              });
            })();
          },
        }) as unknown as ResearchService,
    });
    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input");
    input!.value = "Keep researching";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    view.contentEl
      .querySelector<HTMLFormElement>(".attest-chat__form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await eventually(() => expect(request).toBeDefined());

    await leaf.detach();
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(request?.signal?.aborted).toBe(false);
    expect(takeNotices()).toEqual([]);
  });
});

describe("chat view citation navigation", () => {
  const webCitation: Citation = {
    id: "web-source",
    label: "Web source",
    source: {
      id: "web-source",
      kind: "web",
      title: "Web source",
      url: "https://example.com/research?q=mobile",
      snippet: "",
      retrievedAt: "2026-01-01T00:00:00.000Z",
      wasContentFetched: true,
    },
  };

  it("uses the injected external opener for web citations", async () => {
    const openExternalUrl = vi.fn();
    const { view, workspace, leaf } = await openView({ openExternalUrl });

    await openCitation(view, webCitation);

    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/research?q=mobile");
    expect(workspace.openedLinks).toEqual([]);
    await leaf.detach();
  });

  it("opens an MCP citation at its claimed address, or its source in the sources window when it has none", async () => {
    const openExternalUrl = vi.fn();
    const { view, workspace, leaf, services } = await openView({ openExternalUrl });
    const source = mcpWebSource();
    const revisionId = "source-1:revision-1";
    services.sessions.update(
      (view as unknown as { session: { sessionId: string } }).session.sessionId,
      {
        sourceRegistry: {
          sources: [
            {
              id: "source-1",
              identity: { kind: "web", canonicalKey: source.url },
              title: "Stored",
              revisions: [
                {
                  id: revisionId,
                  contentHash: "hash",
                  capturedAt: "2026-01-01T00:00:00.000Z",
                  status: "active",
                  usages: [],
                  chunks: [{ id: revisionId, text: "Plan", contentHash: "hash", score: 1, source }],
                },
              ],
            },
          ],
        },
      },
    );

    await openCitation(view, { id: revisionId, label: "ignored", source });

    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".attest-chat-sources-modal-host")).toHaveLength(1);
    expect(document.querySelector(`[data-revision-id="${revisionId}"].is-targeted`)).not.toBeNull();

    await openCitation(view, {
      id: revisionId,
      label: "ignored",
      source: mcpWebSource({ claimedUrl: "https://example.com/p" }),
    });

    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/p");
    expect(workspace.openedLinks).toEqual([]);
    await leaf.detach();
  });

  it("keeps vault citations on Workspace.openLinkText", async () => {
    const openExternalUrl = vi.fn();
    const { view, workspace, leaf } = await openView({ openExternalUrl });

    await openCitation(view, {
      id: "vault-source",
      label: "Vault source",
      source: {
        id: "vault-source",
        kind: "markdown",
        title: "Vault source",
        path: "Notes/Mobile.md",
        headingPath: ["Support"],
      },
    });

    await openCitation(view, {
      id: "disk-source",
      label: "Disk source",
      source: {
        id: "disk-source",
        kind: "pdf",
        title: "Report.pdf",
        path: "attest-file:one/Report.pdf",
        pageNumber: 2,
      },
    });

    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(workspace.openedLinks).toEqual([{ target: "Notes/Mobile.md", sourcePath: "" }]);
    await leaf.detach();
  });

  it("rejects non-http external citation targets before invoking the opener", async () => {
    const openExternalUrl = vi.fn();
    const { view, leaf } = await openView({ openExternalUrl });

    await openCitation(view, {
      ...webCitation,
      source: {
        id: "unsafe-web",
        kind: "web",
        title: "Unsafe web source",
        url: "javascript:alert(1)",
        snippet: "",
        retrievedAt: "2026-01-01T00:00:00.000Z",
        wasContentFetched: false,
      },
    });

    expect(openExternalUrl).not.toHaveBeenCalled();
    await leaf.detach();
  });

  it("uses a temporary anchor only for validated HTTP(S) fallback URLs", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const popoutDocument = document.implementation.createHTMLDocument("Popout");
    const globalCreateElement = vi.spyOn(document, "createElement").mockImplementation(() => {
      throw new Error("global document used");
    });

    try {
      expect(openExternalUrlWithAnchor("https://example.com/source", popoutDocument)).toBe(true);
      expect(openExternalUrlWithAnchor("javascript:alert(1)", popoutDocument)).toBe(false);
    } finally {
      globalCreateElement.mockRestore();
    }

    expect(click).toHaveBeenCalledTimes(1);
    expect(popoutDocument.querySelector('a[href="https://example.com/source"]')).toBeNull();
  });
});

describe("saved chats from the chat view", () => {
  it("loads a saved conversation selected from the empty-chat history and flags its recovery", async () => {
    const loadSavedChat = vi.fn(async () => ({ ...savedChat, recoveredFrom: "previous" as const }));
    const { view, leaf } = await openView({ loadSavedChat });

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();

    await eventually(() => {
      expect(loadSavedChat).toHaveBeenCalledWith(savedChat.id);
      expect(view.contentEl.querySelector(".attest-chat__message-text")?.textContent).toBe(
        "Find sources",
      );
    });
    expect(view.contentEl.querySelector(".attest-chat__empty-state")).toBeNull();
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      "This chat was restored from its previous saved version because the latest file could not be read. Sub-agents stay off in it until the chat is saved again.",
    ]);
    await leaf.detach();
  });

  it("notifies the reader and refreshes the history when a listed chat was removed", async () => {
    const loadSavedChat = vi.fn(async () => null);
    const listSavedChats = vi.fn(async () => [summary]);
    const { view, leaf } = await openView({ loadSavedChat, listSavedChats });

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();

    await eventually(() => expect(loadSavedChat).toHaveBeenCalledWith(summary.id));
    await eventually(() => {
      expect(takeNotices().map((notice) => notice.message)).toEqual(["Saved chat was not found."]);
    });
    expect(listSavedChats).toHaveBeenCalledTimes(2);
    expect(view.contentEl.querySelector(".attest-chat__empty-state")).not.toBeNull();
    await leaf.detach();
  });

  it("updates saved chats through the history popover", async () => {
    const setSavedChatFavorite = vi.fn(async () => {});
    const renameSavedChat = vi.fn(async () => {});
    const { manager, repository } = createTestSessionManager();
    const deleteSavedChat = vi.spyOn(repository, "deleteChat");
    const { view, leaf } = await openView({
      setSavedChatFavorite,
      renameSavedChat,
      sessions: manager,
    });

    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__icon-button")[0]?.click();
    await eventually(() => {
      expect(view.contentEl.querySelector(".attest-chat__history-popover")).not.toBeNull();
    });

    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__saved-action")[1]?.click();
    await eventually(() => expect(setSavedChatFavorite).toHaveBeenCalledWith(summary.id, true));

    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__saved-action")[2]?.click();
    const titleInput = view.contentEl.querySelector<HTMLInputElement>(
      ".attest-chat__saved-title-input",
    );
    titleInput!.value = "Renamed research";
    titleInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await eventually(() => {
      expect(renameSavedChat).toHaveBeenCalledWith(summary.id, "Renamed research");
    });

    view.contentEl
      .querySelectorAll<HTMLButtonElement>(".attest-chat__saved-action--delete")[0]
      ?.click();
    await eventually(() => expect(deleteSavedChat).toHaveBeenCalledWith(summary.id));
    await eventually(() => {
      expect(takeNotices().map((notice) => notice.message)).toContain("Chat deleted.");
    });
    await leaf.detach();
  });

  it("forks the open chat, opens the copy, and keeps the chat open when a fork fails", async () => {
    const runs = gatedResearch();
    const { manager: sessions, repository } = createTestSessionManager({
      createResearchService: runs.service,
    });
    await repository.saveChat({
      ...savedChat,
      messages: [
        ...savedChat.messages,
        { role: "assistant", content: "Copied answer", createdAt: summary.updatedAt },
      ],
    });
    const { view, leaf } = await openView({
      sessions,
      listSavedChats: () => repository.listChats(),
      loadSavedChat: (id) => repository.loadChat(id),
    });
    await eventually(() =>
      expect(
        view.contentEl.querySelector('.attest-chat__empty-state [aria-label="Fork chat"]'),
      ).not.toBeNull(),
    );
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const fork = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__message-fork");
    await eventually(() => expect(fork()).not.toBeNull());
    takeNotices();
    const notices: string[] = [];
    const collect = () => notices.push(...takeNotices().map((notice) => notice.message));

    fork()?.click();
    await eventually(() => {
      collect();
      expect(notices).toEqual(["Forked to a new chat"]);
    });
    const titles = (await repository.listChats()).map((chat) => chat.title);
    expect(titles.sort()).toEqual(["Pending fetch", "Pending fetch (fork)"]);
    const opened = view.displayedSession?.chatId;
    expect(opened).not.toBe(savedChat.id);
    expect(view.contentEl.querySelector(".attest-chat__transcript.is-fork-opening")).not.toBeNull();
    const origin = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__fork-origin button");
    expect(origin()?.textContent).toBe("Original chat");
    expect(origin()?.title).toBe("Pending fetch");
    expect(
      origin()?.parentElement?.previousElementSibling?.classList.contains("is-before-fork-origin"),
    ).toBe(true);
    expect(origin()?.parentElement).toBe(
      Array.from(
        view.contentEl.querySelectorAll(".attest-chat__transcript .attest-chat__message"),
      ).at(-1)?.nextElementSibling,
    );

    vi.spyOn(repository, "commitChatDocument").mockRejectedValueOnce(new Error("Read-only vault"));
    fork()?.click();
    await eventually(() => {
      collect();
      expect(notices.at(-1)).toBe("The chat could not be forked: Something went wrong in Attest.");
    });
    expect(view.displayedSession?.chatId).toBe(opened);

    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = "Question after forking";
    input.dispatchEvent(new Event("input"));
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")!.click();
    await eventually(() => {
      expect(origin()?.parentElement?.nextElementSibling?.textContent).toContain(
        "Question after forking",
      );
    });
    runs.end(0);
    await settle();

    origin()?.click();
    await eventually(() => {
      expect(view.displayedSession?.chatId).toBe(savedChat.id);
      expect(origin()).toBeNull();
    });
    expect(view.contentEl.querySelector(".attest-chat__transcript.is-fork-opening")).toBeNull();
    await leaf.detach();
  });

  it("keeps the fork open when its original chat has been deleted", async () => {
    const { manager: sessions, repository } = createTestSessionManager();
    const parent = await repository.saveChat({
      ...savedChat,
      messages: [
        ...savedChat.messages,
        { role: "assistant", content: "Copied answer", createdAt: summary.updatedAt },
      ],
    });
    const { sessionId } = sessions.adoptChat(parent, parent.chatSettings);
    const fork = await sessions.forkChat({ sessionId }, "Only the fork remains");
    if (!fork.ok) throw new Error("Could not create fixture fork");
    await sessions.deleteChat(parent.id);
    expect(await repository.loadChat(parent.id)).toBeNull();
    const { view, leaf } = await openView({
      sessions,
      listSavedChats: () => repository.listChats(),
      loadSavedChat: (id) => repository.loadChat(id),
    });
    try {
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
      const origin = () =>
        view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__fork-origin button");
      await eventually(() => expect(view.displayedSession?.chatId).toBe(fork.chatId));
      expect(origin()).toMatchObject({ textContent: "Original chat", title: "", disabled: false });
      takeNotices();
      origin()?.click();
      const notices: string[] = [];
      await eventually(() => {
        notices.push(...takeNotices().map((notice) => notice.message));
        expect(notices).toEqual([createTranslator("en").t("chat.notice.savedChatNotFound")]);
      });
      expect(view.displayedSession?.chatId).toBe(fork.chatId);
      expect(origin()).toMatchObject({ textContent: "Original chat", disabled: false });
      expect(view.contentEl.textContent).toContain("Copied answer");
    } finally {
      await leaf.detach();
    }
  });

  it("rolls turns back one at a time, restoring the first question and returning the saved chat to idle", async () => {
    const createdAt = summary.updatedAt;
    const clarified: SavedChat = {
      ...savedChat,
      lastRun: { runId: "last-run", startedAt: createdAt, status: "completed" },
      messages: [
        { role: "user", content: "Find sources", createdAt },
        {
          role: "assistant",
          content: "Which period?",
          createdAt,
          answer: {
            ...completedAnswer,
            clarification: {
              questions: [{ questionId: "period", prompt: "Which period?", suggestions: [] }],
            },
          },
        },
        {
          role: "user",
          content: "Last year",
          createdAt,
          clarificationReply: { answers: { period: "Last year" }, skipped: false },
        },
        { role: "assistant", content: "Done", createdAt },
        { role: "user", content: "Compare them", createdAt, contextPaths: ["Notes/Period.md"] },
        { role: "assistant", content: "Compared", createdAt },
      ],
    };
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(clarified);
    const { view, leaf } = await openView({
      sessions,
      listSavedChats: () => repository.listChats(),
      loadSavedChat: (id) => repository.loadChat(id),
    });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const rollback = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__message-rollback");
    await eventually(() => expect(rollback()).not.toBeNull());
    takeNotices();

    const rollBack = async () => {
      rollback()?.click();
      const confirm = () => document.querySelector<HTMLButtonElement>("button.mod-warning");
      await eventually(() => expect(confirm()).not.toBeNull());
      confirm()?.click();
      await eventually(() => {
        expect(takeNotices().map((notice) => notice.message)).toEqual(["Last turn rolled back"]);
      });
    };
    const messageCount = () => view.contentEl.querySelectorAll(".attest-chat__message").length;
    const composer = () => view.contentEl.querySelector("textarea.attest-chat__input");

    await rollBack();
    expect(messageCount()).toBe(4);
    expect(composer()).toHaveProperty("value", "Compare them");
    expect(view.contentEl.textContent).toContain("Period.md");

    await rollBack();
    expect(messageCount()).toBe(2);
    expect(composer()).toHaveProperty("value", "Compare them");
    expect(view.contentEl.querySelector(".attest-clarification-card textarea")).not.toBeNull();
    expect(rollback()?.getAttribute("aria-disabled")).toBeNull();

    await rollBack();
    expect(messageCount()).toBe(0);
    expect(composer()).toHaveProperty("value", "Find sources\n\nCompare them");
    expect(rollback()).toBeNull();
    expect(view.displayedSession?.status).toBe("idle");
    const persisted = await repository.loadChat(clarified.id);
    expect(persisted).toMatchObject({
      id: clarified.id,
      messages: [],
      lastAnswer: null,
      chatSettings: clarified.chatSettings,
    });
    expect(persisted?.lastRun).toBeUndefined();
    await leaf.detach();
  });

  it("surfaces a refused rollback as a dimmed button or a notice without a dialog", async () => {
    const createdAt = summary.updatedAt;
    const turns: SavedChat = {
      ...savedChat,
      messages: [
        { role: "user", content: "Find sources", createdAt },
        { role: "assistant", content: "Found", createdAt },
        { role: "user", content: "Research it", createdAt, researchTurn: true },
        { role: "assistant", content: "Researched", createdAt },
      ],
    };
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(turns);
    const { view, leaf } = await openView({
      sessions,
      loadSavedChat: (id) => repository.loadChat(id),
    });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const rollback = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__message-rollback");
    await eventually(() => expect(rollback()).not.toBeNull());
    takeNotices();

    rollback()?.click();
    expect(rollback()?.getAttribute("aria-disabled")).toBe("true");
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      "A Deep Research turn cannot be rolled back. Fork the chat instead.",
    ]);

    await leaf.detach();

    const plain: SavedChat = {
      ...turns,
      messages: turns.messages.map(({ researchTurn: _researchTurn, ...message }) => message),
    };
    const second = createTestSessionManager();
    await second.repository.saveChat(plain);
    vi.spyOn(second.manager, "previewRollback").mockResolvedValueOnce({
      ok: false,
      refusal: "sub-agent-continued",
    });
    const reopened = await openView({
      sessions: second.manager,
      loadSavedChat: (id) => second.repository.loadChat(id),
    });
    reopened.view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const enabled = () =>
      reopened.view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__message-rollback");
    await eventually(() => expect(enabled()).not.toBeNull());
    takeNotices();
    enabled()?.click();
    await eventually(() => {
      expect(takeNotices().map((notice) => notice.message)).toEqual([
        "A sub-agent session of this turn also belongs to an earlier turn, so the turn cannot be rolled back.",
      ]);
    });
    expect(document.querySelector("button.mod-warning")).toBeNull();
    await reopened.leaf.detach();
  });

  it("drops a rollback preview that arrives after another chat is opened and previews a grown chat again", async () => {
    const createdAt = summary.updatedAt;
    const chat: SavedChat = {
      ...savedChat,
      messages: [
        { role: "user", content: "One", createdAt },
        { role: "assistant", content: "First", createdAt },
        { role: "user", content: "Two", createdAt },
        { role: "assistant", content: "Second", createdAt },
      ],
    };
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(chat);
    const { view, leaf } = await openView({
      sessions,
      loadSavedChat: (id) => repository.loadChat(id),
    });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const rollback = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__message-rollback");
    await eventually(() => expect(rollback()).not.toBeNull());
    const sessionId = view.displayedSession!.sessionId;
    const confirm = () => document.querySelector<HTMLButtonElement>("button.mod-warning");
    takeNotices();

    rollback()?.click();
    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')?.click();
    await settle();
    expect(confirm()).toBeNull();

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => expect(rollback()).not.toBeNull());
    rollback()?.click();
    await eventually(() => expect(confirm()).not.toBeNull());
    sessions.update(sessionId, {
      messages: [...chat.messages, { role: "user", content: "Three", createdAt }],
    });
    await sessions.save(sessionId);
    const stale = confirm()!;
    stale.click();
    await eventually(() => expect(confirm()).not.toBeNull());
    expect(confirm()).not.toBe(stale);
    expect((await repository.loadChat(savedChat.id))?.messages).toHaveLength(5);
    expect(takeNotices()).toEqual([]);
    document
      .querySelector(".attest-confirm-modal__actions button")
      ?.dispatchEvent(new MouseEvent("click"));
    await leaf.detach();
  });

  it("saves the loaded conversation before starting a clean chat", async () => {
    const { manager, repository } = createTestSessionManager();
    await repository.saveChat(savedChat);
    const saveChat = vi.spyOn(repository, "commitChatDocument");
    const { view, leaf } = await openView({ sessions: manager });
    const newChat = () => view.contentEl.querySelector('[aria-label="New chat"]');
    expect(newChat()).toBeNull();

    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => {
      expect(view.contentEl.querySelector(".attest-chat__message-text")?.textContent).toBe(
        "Find sources",
      );
    });

    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')?.click();
    await eventually(() => {
      expect(saveChat).toHaveBeenCalledWith(expect.objectContaining({ chatId: savedChat.id }));
      expect(view.contentEl.querySelector(".attest-chat__message")).toBeNull();
    });
    expect(view.contentEl.querySelector(".attest-chat__empty-state")).not.toBeNull();
    expect(newChat()).toBeNull();
    await leaf.detach();
  });
});

describe("chat MCP server set", () => {
  async function openSavedChat(fileSystem: MemoryFileSystem, mcpServers = profiles()) {
    const repository = new FileChatRepository({ fileSystem, folder: "chats" });
    const { manager } = createTestSessionManager({ repository });
    const opened = await openView({
      sessions: manager,
      getMcpServers: () => mcpServers,
      getChatModelProfiles: () => [
        { id: "model", name: "Model" },
        { id: "other", name: "Other" },
      ],
      loadSavedChat: (id) => repository.loadChat(id),
    });
    opened.view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() =>
      expect(opened.view.contentEl.querySelector(".attest-chat__message-text")?.textContent).toBe(
        "Find sources",
      ),
    );
    const stored = async () => (await repository.loadChat(savedChat.id))?.chatSettings;
    return { ...opened, stored };
  }

  function profiles() {
    return [mcpServerProfile("docs", false), mcpServerProfile("tracker", true)];
  }

  async function seed(): Promise<MemoryFileSystem> {
    const fileSystem = new MemoryFileSystem();
    await new FileChatRepository({ fileSystem, folder: "chats" }).saveChat(savedChat);
    return fileSystem;
  }

  it("saves a per-chat override without touching settings and restores it on reopen", async () => {
    const fileSystem = await seed();
    const mcpServers = profiles();
    const first = await openSavedChat(fileSystem, mcpServers);

    await first.view.setMcpServerEnabled("docs", true);

    expect((await first.stored())?.mcpServerOverrides).toEqual({ docs: true });
    expect(mcpServers).toEqual(profiles());
    await first.leaf.detach();

    const second = await openSavedChat(fileSystem);
    await second.view.setMcpServerEnabled("tracker", false);
    expect((await second.stored())?.mcpServerOverrides).toEqual({ docs: true, tracker: false });
    await second.leaf.detach();
  });

  it("keeps the override through a model change and removes the field on reset", async () => {
    const fileSystem = await seed();
    const { view, leaf, stored } = await openSavedChat(fileSystem);
    await view.setMcpServerEnabled("docs", true);

    view.contentEl.querySelector<HTMLButtonElement>("button.attest-chat__dropdown--model")?.click();
    Array.from(document.querySelectorAll<HTMLElement>(".menu-item"))
      .find((item) => item.textContent === "Other")
      ?.click();
    await eventually(async () => expect((await stored())?.chatModelProfileId).toBe("other"));
    expect((await stored())?.mcpServerOverrides).toEqual({ docs: true });

    await view.resetMcpServers();
    expect(await fileSystem.readText(`chats/${savedChat.id}.json`)).not.toContain(
      "mcpServerOverrides",
    );
    await leaf.detach();
  });
});

describe("chat view research composition", () => {
  it("composes the research turn for the active search mode", async () => {
    const createResearchService = vi.fn(() => ({
      answer: async function* answer() {
        return;
      },
    }));
    const { view, leaf } = await openView({
      getDefaultSearchMode: () => "webOnly",
      createResearchService:
        createResearchService as unknown as AttestChatViewServices["createResearchService"],
    });

    const input = view.contentEl.querySelector<HTMLTextAreaElement>("textarea.attest-chat__input");
    input!.value = "What happened today?";
    input!.dispatchEvent(new Event("input"));
    view.contentEl.querySelector<HTMLButtonElement>("button.attest-chat__submit")?.click();

    await eventually(() => {
      expect(createResearchService).toHaveBeenCalledWith("model", "index", "webOnly");
    });
    await leaf.detach();
  });
});

describe("chat view with MCP tools and no index", () => {
  it("sends and compacts while the chat offers an MCP tool and refuses again once the server is off", async () => {
    const servers = [mcpProfileWithTools("tracker", "Tracker", ["search"])];
    const model = { id: "model", name: "Model", supportsAgentMode: true, toolsEnabled: true };
    const noIndex = createTranslator("en").t("chat.status.noIndex");
    const turns: { searchMode: string | undefined; indexOptional: boolean }[] = [];
    const summarize = vi.fn(async () => {
      throw new Error("The summary is not under test.");
    });
    const sessions = createChatSessionManager({
      repository: new FileChatRepository({ fileSystem: new MemoryFileSystem(), folder: "chats" }),
      createResearchService: (_model, _index, searchMode, _chatId, _stop, _depth, options) => {
        turns.push({ searchMode, ...options });
        return {
          answer: async function* answer() {
            return;
          },
        } as unknown as ResearchService;
      },
      mcp: { profiles: () => servers, desktop: true },
      persistDiagnostics: () => false,
      isDebugCapture: () => false,
      logError: () => {},
    });
    const createResearchService = vi.fn(
      () => ({ summarizeChatHistoryForCompaction: summarize }) as unknown as ResearchService,
    );
    const { view, leaf } = await openView({
      sessions,
      createResearchService,
      getMcpServers: () => servers,
      getIndexProfiles: () => [],
      getDefaultIndexProfileId: () => "",
      getDefaultResearchMode: () => "thinking",
      getChatModelProfiles: () => [model],
    });
    const ask = (question: string) => {
      const input = view.contentEl.querySelector<HTMLTextAreaElement>(
        "textarea.attest-chat__input",
      )!;
      input.value = question;
      input.dispatchEvent(new Event("input"));
      view.contentEl.querySelector<HTMLButtonElement>("button.attest-chat__submit")!.click();
    };
    const submit = () =>
      view.contentEl.querySelector<HTMLButtonElement>("button.attest-chat__submit")!;

    ask("Which issues are open?");
    await eventually(() => {
      expect(turns).toEqual([{ searchMode: "indexOnly", indexOptional: true }]);
      expect(submit().dataset.mode).toBe("ask");
    });

    const sessionId = view.displayedSession!.sessionId;
    sessions.update(sessionId, {
      messages: Array.from({ length: 12 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Message ${index}`,
        createdAt: "2026-01-01T00:00:00.000Z",
      })),
    });
    ask("/compact");
    await eventually(() => {
      expect(summarize).toHaveBeenCalledTimes(1);
    });
    expect(createResearchService).toHaveBeenCalledWith("model", "", "none");

    await view.setMcpServerEnabled("tracker", false);
    expect(submit().disabled).toBe(true);
    expect(submit().getAttribute("aria-label")).toBe(noIndex);
    ask("And now?");
    await view.runCommand({ contextPaths: [], question: "And now?", submit: true });
    expect(turns).toHaveLength(1);

    await sessions.start(sessionId, {
      question: "Without servers?",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      activeFilePath: undefined,
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    });
    await eventually(() => {
      expect(turns[1]).toEqual({ searchMode: "indexOnly", indexOptional: false });
      expect(submit().dataset.mode).toBe("ask");
    });

    await view.setMcpServerEnabled("tracker", true);
    expect(submit().disabled).toBe(false);
    model.toolsEnabled = false;
    await view.setMcpServerEnabled("tracker", true);
    expect(submit().getAttribute("aria-label")).toBe(noIndex);

    model.toolsEnabled = true;
    sessions.update(sessionId, {
      chatSettings: { ...view.displayedSession!.chatSettings, researchMode: "instant" },
    });
    await view.setMcpServerEnabled("tracker", true);
    expect(submit().disabled).toBe(false);
    await sessions.start(sessionId, {
      question: "In Instant?",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      activeFilePath: undefined,
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    });
    await eventually(() => {
      expect(turns[2]).toEqual({ searchMode: "indexOnly", indexOptional: true });
    });
    takeNotices();
    await leaf.detach();
  });
});

describe("chat view report export", () => {
  it("hands the export the charts and blocks of the report message", async () => {
    const artifacts = [metricsArtifact("report-chart-1")];
    const report = finishedReport("%%attest-artifact report-chart-1%%");
    const state: ResearchState = { ...pendingResearch(), phase: "completed", report };
    const chat: SavedChat = {
      ...savedChat,
      messages: [
        ...savedChat.messages,
        {
          role: "assistant",
          content: report.markdown,
          createdAt: summary.updatedAt,
          research: { researchId: state.researchId, artifact: "plan", revision: state.revision },
          answer: { ...completedAnswer, answer: report.markdown, artifacts },
        },
      ],
      deepResearch: { status: "ready", section: nextResearchSection(null, state) },
    };
    const exportResearchReport = vi.fn(async () => ({ path: "Attest/Research/Report.md" }));
    const { view } = await openView({ loadSavedChat: async () => chat, exportResearchReport });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
    const button = () =>
      [...view.contentEl.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("xport"),
      );
    await eventually(() => expect(button()).toBeDefined());

    button()!.click();

    await eventually(() =>
      expect(exportResearchReport).toHaveBeenCalledWith(
        expect.objectContaining({ markdown: report.markdown }),
        expect.objectContaining({ researchId: state.researchId, artifacts }),
        undefined,
      ),
    );
  });
});

describe("chat view report fixes", () => {
  it("names the sources a branch searches only in a chat that has the index or web search", async () => {
    const state = proposingResearch();
    const reference = {
      researchId: state.researchId,
      artifact: "plan" as const,
      revision: state.revision,
    };
    const review = async (
      chatSettings: SavedChat["chatSettings"],
      services: Partial<AttestChatViewServices> = {},
    ): Promise<string> => {
      const chat: SavedChat = {
        ...savedChat,
        chatSettings,
        messages: [
          ...savedChat.messages,
          { role: "assistant", content: "", createdAt: summary.updatedAt, research: reference },
        ],
        deepResearch: { status: "ready", section: nextResearchSection(null, state) },
      };
      const { view, leaf } = await openView({ loadSavedChat: async () => chat, ...services });
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
      const card = () => view.contentEl.querySelector(".attest-research-review");
      await eventually(() => expect(card()).not.toBeNull());
      const text = card()!.textContent!;
      await leaf.detach();
      return text;
    };

    expect(await review(savedChat.chatSettings)).toContain("Searches your notes");
    const unbuilt = { hasUsableIndex: () => false, isWebSearchEnabled: () => false };
    expect(
      await review({ ...savedChat.chatSettings, searchMode: "indexAndWeb" }, unbuilt),
    ).not.toContain("Searches");
  });
});

describe("chat view clarification card", () => {
  it("keeps the typed answers and shows the refusal after the transcript re-rendered", async () => {
    const { manager, repository } = createTestSessionManager();
    const start = vi.fn(async () => ({ started: false, error: new Error("disk full") }));
    manager.start = start as unknown as typeof manager.start;
    const asked: ChatDisplayMessage = {
      id: "asked",
      role: "assistant",
      content: "",
      createdAt: summary.updatedAt,
      answer: {
        ...completedAnswer,
        answer: "",
        clarification: {
          questions: [{ questionId: "question-1", prompt: "Which database?", suggestions: [] }],
        },
      },
    };
    const chat: SavedChat = { ...savedChat, messages: [...savedChat.messages, asked] };
    await repository.saveChat(chat);
    const { view, leaf } = await openView({ sessions: manager, loadSavedChat: async () => chat });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    const card = () => view.contentEl.querySelector(".attest-clarification-card")!;
    const send = () =>
      [...card().querySelectorAll("button")].find((el) => el.textContent === "Send answers")!;
    await eventually(() => expect(card()).not.toBeNull());
    const field = card().querySelector("textarea")!;
    field.value = "Postgres";
    field.dispatchEvent(new Event("input"));

    send().click();

    await eventually(() => {
      expect(card().querySelector("[role=alert]")!.textContent).toBe(
        "The chat could not be saved, so the run did not start.",
      );
    });
    expect(card().querySelector("textarea")).not.toBe(field);
    expect(card().querySelector("textarea")!.value).toBe("Postgres");
    send().click();
    await eventually(() => expect(start).toHaveBeenCalledTimes(2));
    await leaf.detach();
  });
});

describe("chat view finished run fold", () => {
  it("folds a saved run, expands it on click and folds it again after a chat switch", async () => {
    const finishedChat: SavedChat = {
      ...savedChat,
      messages: [
        ...savedChat.messages,
        {
          id: "run-1",
          role: "assistant",
          content: "Done",
          createdAt: summary.updatedAt,
          researchProgress: {
            ...streamingAssistant.researchProgress!,
            phase: "complete",
            reasoning: { phase: "complete", segments: [], durationMs: 9_000 },
            chain: [searchWeb],
          },
        },
      ],
    };
    const { manager: sessions, repository } = createTestSessionManager();
    await repository.saveChat(finishedChat);
    const { view, leaf } = await openView({ sessions, loadSavedChat: async () => finishedChat });
    const summaryRow = () =>
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__workflow-summary");
    const openSaved = async () => {
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
      await eventually(() => expect(summaryRow()).not.toBeNull());
    };

    await openSaved();
    expect(view.contentEl.querySelector('[data-tool-id="search"]')).toBeNull();

    summaryRow()!.click();
    expect(view.contentEl.querySelector('[data-tool-id="search"]')).not.toBeNull();

    view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click();
    await eventually(() => expect(summaryRow()).toBeNull());
    await openSaved();

    expect(summaryRow()?.getAttribute("aria-expanded")).toBe("false");
    await leaf.detach();
  });
});

/** Opens a saved pending plan with a historical card and the real view lifecycle. */
async function openPendingPlan(
  options: Parameters<typeof createTestSessionManager>[0] = {},
  otherChat?: SavedChatSummary & { copyPlan?: boolean },
) {
  const { manager, repository } = createTestSessionManager(options);
  const pending = pendingResearch();
  const reference = (revision: number): NonNullable<ChatDisplayMessage["research"]> => ({
    researchId: pending.researchId,
    artifact: "plan",
    revision,
  });
  const message = (revision: number): ChatDisplayMessage => ({
    role: "assistant",
    content: "",
    research: reference(revision),
    createdAt: summary.updatedAt,
  });
  const data = (state: ResearchState) => ({
    status: "ready" as const,
    section: nextResearchSection(null, state),
  });
  const chat: SavedChat = {
    ...savedChat,
    messages: [...savedChat.messages, message(pending.revision - 1), message(pending.revision)],
    deepResearch: data(pending),
  };
  await repository.saveChat({ ...chat, researchSection: data(pending).section });
  if (otherChat)
    await repository.saveChat({
      ...savedChat,
      id: otherChat.id,
      title: otherChat.title,
      ...(otherChat.copyPlan
        ? { messages: chat.messages, researchSection: data(pending).section }
        : {}),
    });
  const opened = await openView({
    sessions: manager,
    listSavedChats: async () => (otherChat ? [summary, otherChat] : [summary]),
    loadSavedChat: (id) => repository.loadChat(id),
  });
  const { view } = opened;
  const button = (root: ParentNode, label: string) =>
    [...root.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const regenerate = () => button(view.contentEl, "Regenerate…");
  const modal = () => document.querySelector<HTMLElement>(".attest-regenerate-plan-modal")!;
  const confirm = () => button(modal(), "Regenerate plan");
  const field = () => modal().querySelector("textarea")!;
  const openSavedPlan = async () => {
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
    await eventually(() => expect(regenerate(), view.contentEl.textContent ?? "").toBeDefined());
  };
  const switchTo = async (chat: SavedChatSummary) => {
    const transcript = () => view.contentEl.querySelector(".attest-chat__transcript");
    const previous = transcript();
    view.contentEl.querySelector<HTMLButtonElement>('button[aria-label^="Chats history"]')!.click();
    const entry = () =>
      [...view.contentEl.querySelectorAll<HTMLElement>(".attest-chat__saved-title")].find(
        (title) => title.textContent === chat.title,
      );
    await eventually(() => expect(entry()).toBeDefined());
    entry()!.click();
    await eventually(() => {
      expect(view.displayedSession?.chatId).toBe(chat.id);
      expect(transcript()).not.toBe(previous);
    });
  };
  const setDraft = (text: string) => {
    const input = field();
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };
  const replaceState = (state: ResearchState, withReference = false) => {
    const session = view.displayedSession!;
    session.deepResearch = data(state);
    if (withReference)
      manager.update(session.sessionId, {
        messages: [...session.messages, message(state.revision)],
      });
  };
  await openSavedPlan();
  return {
    ...opened,
    manager,
    repository,
    pending,
    regenerate,
    modal,
    confirm,
    field,
    button,
    setDraft,
    replaceState,
    openSavedPlan,
    switchTo,
  };
}

describe("chat view plan regeneration", () => {
  it("waits for Mod+Enter outside composition and sends a blank instruction once", async () => {
    const runs = gatedResearch();
    const plan = await openPendingPlan({ createResearchService: runs.service });
    plan.regenerate().click();
    plan.regenerate().click();
    expect(document.querySelectorAll(".attest-regenerate-plan-modal")).toHaveLength(1);
    expect(document.activeElement).toBe(plan.field());
    expect(plan.field().maxLength).toBe(MAX_RESEARCH_TEXT_CHARS);
    plan.setDraft("   ");
    plan.modal().querySelector<HTMLInputElement>('input[value="conservative"]')!.click();
    const field = plan.field();
    const confirm = (ctrlKey: boolean, isComposing = false) =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ctrlKey, isComposing }),
      );

    confirm(false);
    confirm(true, true);
    expect(plan.modal()).not.toBeNull();
    expect(runs.requests).toHaveLength(0);
    confirm(true);
    confirm(true);
    expect(plan.modal()).toBeNull();
    await eventually(() => expect(runs.requests).toHaveLength(1));
    expect(runs.requests[0]).toMatchObject({
      question: "Regenerate the research plan",
      research: {
        type: "decision",
        decision: { payload: { action: "regenerate", instruction: null, preset: "conservative" } },
      },
    });
    runs.end(0);
    await eventually(() => expect(plan.regenerate()).toBeDefined());
    await plan.leaf.detach();
  });

  it("keeps a regeneration marked through idle-chat switches during startup and execution", async () => {
    const runs = gatedResearch();
    const idle = { ...summary, id: "idle-chat", title: "Idle chat" };
    const plan = await openPendingPlan({ createResearchService: runs.service }, idle);
    const root = plan.view.contentEl;
    const expectSent = () => {
      expect(root.querySelector(".attest-research-decision [role=status]")?.textContent).toBe(
        "Regenerating the plan…",
      );
      expect(plan.regenerate()).toBeUndefined();
    };
    let release!: () => void;
    const starting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = plan.manager.start.bind(plan.manager);
    const submit = vi.spyOn(plan.manager, "start").mockImplementationOnce(async (...args) => {
      await starting;
      return start(...args);
    });

    plan.regenerate().click();
    plan.confirm().click();
    await eventually(() => expect(submit).toHaveBeenCalledTimes(1));
    await plan.switchTo(idle);
    await plan.switchTo(summary);
    await eventually(expectSent);

    const next = { ...plan.pending, revision: plan.pending.revision + 1 };
    plan.replaceState(next);
    plan.view.redisplay();
    expect(plan.regenerate().disabled).toBe(true);
    plan.regenerate().click();
    expect(plan.modal()).toBeNull();
    plan.replaceState(plan.pending);
    plan.view.redisplay();

    release();
    await eventually(() => expect(runs.requests).toHaveLength(1));
    await plan.switchTo(idle);
    await plan.switchTo(summary);
    await eventually(expectSent);
    runs.end(0);
    await eventually(() => expect(plan.regenerate().disabled).toBe(false));
    expect(submit).toHaveBeenCalledTimes(1);
    await plan.leaf.detach();
  });

  it("keeps drafts with their saved chat and drops them only when that chat has a newer plan", async () => {
    const copy = { ...summary, id: "copied-chat", title: "Copied plan", copyPlan: true };
    const plan = await openPendingPlan({}, copy);
    const start = vi.spyOn(plan.manager, "start");
    plan.regenerate().click();
    const draft = "Separate the costs by region";
    plan.setDraft(draft);
    plan.modal().querySelector<HTMLInputElement>('input[value="conservative"]')!.click();
    plan.button(plan.modal(), "Cancel").click();
    expect(plan.modal()).toBeNull();
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    expect(plan.modal().querySelector<HTMLInputElement>('input[value="thorough"]')?.checked).toBe(
      true,
    );
    plan.field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(plan.modal()).toBeNull();
    const selectBranch = () =>
      plan.view.contentEl.querySelector<HTMLButtonElement>(".attest-research-plan-branch__select")!;
    selectBranch().click();
    await plan.switchTo(copy);
    plan.regenerate().click();
    expect(plan.field().value).toBe("");
    expect(selectBranch().getAttribute("aria-expanded")).toBe("false");
    const copyDraft = "Check the primary sources";
    plan.setDraft(copyDraft);

    await plan.switchTo(summary);
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    expect(selectBranch().getAttribute("aria-expanded")).toBe("true");

    await plan.switchTo(copy);
    plan.regenerate().click();
    expect(plan.field().value).toBe(copyDraft);
    const next = withPlanForReview(
      plan.pending,
      { ...plan.pending.plan!, revision: plan.pending.plan!.revision + 1 },
      "decision-2",
      summary.updatedAt,
    );
    plan.replaceState(next, true);
    plan.view.redisplay();
    plan.button(plan.modal(), "Cancel").click();
    plan.regenerate().click();
    expect(plan.field().value).toBe("");
    await plan.switchTo(summary);
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    expect(selectBranch().getAttribute("aria-expanded")).toBe("true");
    expect(start).not.toHaveBeenCalled();
    await plan.leaf.detach();
  });

  it.each([
    { startup: "successful", refused: false },
    { startup: "refused", refused: true },
  ])("guards both views through a $startup regeneration startup", async ({ refused }) => {
    const runs = gatedResearch();
    const first = await openPendingPlan({ createResearchService: runs.service });
    const second = await openView({ sessions: first.manager });
    expect(second.view.displayedSession?.sessionId).toBe(first.view.displayedSession?.sessionId);
    first.regenerate().click();
    const firstModal = first.modal();
    const regenerateInSecondView = () => first.button(second.view.contentEl, "Regenerate…");
    regenerateInSecondView().click();
    const secondModal = [
      ...document.querySelectorAll<HTMLElement>(".attest-regenerate-plan-modal"),
    ].find((modal) => modal !== firstModal)!;
    expect(secondModal).toBeDefined();

    const start = vi.spyOn(first.manager, "start");
    const commit = first.repository.commitChatDocument.bind(first.repository);
    let modelSavePaused = false;
    let runSavePaused = false;
    let releaseModel!: () => void;
    let releaseRun!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    vi.spyOn(first.repository, "commitChatDocument").mockImplementation(async (input) => {
      if (input.chat?.lastRun?.status === "running" && !runSavePaused) {
        runSavePaused = true;
        await runGate;
        if (refused) throw new Error("Run startup save failed");
      } else if (!modelSavePaused) {
        modelSavePaused = true;
        await modelGate;
      }
      return commit(input);
    });

    try {
      first.button(firstModal, "Regenerate plan").click();
      await eventually(() => expect(modelSavePaused).toBe(true));
      expect(start).not.toHaveBeenCalled();
      expect(second.view.displayedSession?.status).toBe("idle");

      first.button(secondModal, "Regenerate plan").click();
      expect(secondModal.isConnected).toBe(true);
      expect(secondModal.querySelector("[role=alert]")?.textContent).toBe(
        "The plan changed while this window was open. Close it and use the latest card.",
      );

      releaseModel();
      await eventually(() => expect(runSavePaused).toBe(true));
      expect(second.view.displayedSession?.status).toBe("idle");
      first.button(secondModal, "Cancel").click();
      regenerateInSecondView().click();
      expect(first.modal()).toBeNull();
      second.view.redisplay();
      expect(regenerateInSecondView().disabled).toBe(true);
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      releaseModel();
      releaseRun();
      try {
        if (refused) {
          await eventually(() => expect(first.regenerate().disabled).toBe(false));
          expect(runs.requests).toHaveLength(0);
        } else {
          await eventually(() => expect(runs.requests).toHaveLength(1));
          runs.end(0);
        }
        await eventually(() => expect(regenerateInSecondView().disabled).toBe(false));
      } finally {
        await first.leaf.detach();
        await second.leaf.detach();
      }
    }

    expect(start).toHaveBeenCalledTimes(1);
  });

  it("checks the decision ID, state revision and running status live on the first confirm", async () => {
    const plan = await openPendingPlan();
    const start = vi.spyOn(plan.manager, "start");
    const draft = "Focus on the estimated costs";
    for (const changed of [
      { ...plan.pending, pending: { ...plan.pending.pending!, decisionId: "decision-2" } },
      { ...plan.pending, revision: plan.pending.revision + 1 },
      plan.pending,
    ]) {
      plan.regenerate().click();
      plan.setDraft(draft);
      plan.replaceState(changed);
      if (changed === plan.pending) plan.view.displayedSession!.status = "running";
      plan.confirm().click();
      expect(plan.modal().querySelector("[role=alert]")?.textContent).toBe(
        "The plan changed while this window was open. Close it and use the latest card.",
      );
      expect(plan.field().value).toBe(draft);
      expect(plan.confirm().disabled).toBe(true);
      plan.button(plan.modal(), "Cancel").click();
      plan.replaceState(plan.pending);
    }
    plan.view.displayedSession!.status = "idle";
    expect(start).not.toHaveBeenCalled();
    await plan.leaf.detach();
  });

  it("restores the instruction for retry after a refusal and after a failure advances state", async () => {
    const answer = vi.fn(async function* (request: ResearchRequest) {
      const research = request.researchState!.read();
      if (research.status !== "ready" || !research.active)
        throw new Error("Expected active research");
      const active = research.active;
      const decision = request.research;
      if (decision?.type !== "decision") throw new Error("Expected a decision");
      const next = applyDecision(active, decision.decision, {
        now: summary.updatedAt,
        nextDecisionId: "decision-2",
      });
      if (!next.ok) throw new Error(next.message);
      await request.researchState!.commit(next.state, active.revision);
      throw deepResearchRejected(
        "research-generation-failed",
        "The plan could not be generated: malformed plan reply.",
      );
    });
    const plan = await openPendingPlan({
      createResearchService: () => ({ answer }) as unknown as ResearchService,
    });
    const start = vi.spyOn(plan.manager, "start").mockResolvedValueOnce({ started: false });
    plan.regenerate().click();
    const draft = "  Focus on @run_subagent costs ";
    plan.setDraft(draft);
    const sent = () =>
      [...plan.view.contentEl.querySelectorAll("[role=status]")].find(
        (entry) => entry.textContent === "Regenerating the plan…",
      );
    plan.confirm().click();
    expect(sent()).toBeDefined();
    await eventually(() => expect(plan.regenerate()).toBeDefined());
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    plan.confirm().click();
    await eventually(() => {
      expect(plan.regenerate()).toBeDefined();
      expect(plan.view.contentEl.textContent).toContain(
        "The plan could not be generated: malformed plan reply.",
      );
    });
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        mode: "deep-research",
        forceSubAgent: undefined,
        question: "Regenerate the research plan: Focus on @run_subagent costs",
        research: {
          type: "decision",
          decision: {
            researchId: plan.pending.researchId,
            decisionId: "decision-1",
            expectedRevision: plan.pending.revision,
            payload: {
              action: "regenerate",
              instruction: "Focus on @run_subagent costs",
              preset: "thorough",
            },
          },
        },
      }),
    );
    const cards = plan.view.contentEl.querySelectorAll(".attest-research-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("An older revision of this plan");
    expect(cards[1]?.contains(plan.regenerate())).toBe(true);
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    start.mockResolvedValueOnce({ started: false });
    plan.confirm().click();
    await eventually(() => expect(start).toHaveBeenCalledTimes(3));
    expect(start.mock.calls[2]![1].research).toMatchObject({
      decision: { decisionId: "decision-2", expectedRevision: plan.pending.revision + 1 },
    });
    await plan.leaf.detach();
  });

  it("closes the modal on a chat switch and releases its controls when the view closes", async () => {
    const plan = await openPendingPlan();
    const start = vi.spyOn(plan.manager, "start");
    plan.regenerate().click();
    const draft = "Find more sources";
    plan.setDraft(draft);
    plan.view.contentEl.querySelector<HTMLButtonElement>('button[aria-label="New chat"]')!.click();
    await eventually(() => expect(plan.modal()).toBeNull());
    await plan.openSavedPlan();
    plan.regenerate().click();
    expect(plan.field().value).toBe(draft);
    const oldConfirm = plan.confirm();
    const oldField = plan.field();
    const oldModal = plan.modal();
    await plan.leaf.detach();

    expect(plan.modal()).toBeNull();
    oldConfirm.click();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    oldModal.appendChild(oldField);
    expect(oldField.dispatchEvent(event)).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });
});

describe("chat view research plan mode", () => {
  function researchPlanChat() {
    const pending = pendingResearch(
      researchPlan([researchBranch(1), researchBranch(2, { priority: "optional" })]),
    );
    const { researchId } = pending;
    const reference = (revision: number) => ({ researchId, artifact: "plan" as const, revision });
    const chat: SavedChat = {
      ...savedChat,
      chatSettings: { ...savedChat.chatSettings, contextMode: "filter" },
      messages: [
        ...savedChat.messages,
        {
          role: "assistant",
          content: "",
          createdAt: summary.updatedAt,
          research: reference(pending.revision),
        },
      ],
      deepResearch: { status: "ready", section: nextResearchSection(null, pending) },
    };
    return { chat, pending, reference, researchId };
  }

  async function openPlanChat(overrides: Partial<AttestChatViewServices>) {
    const opened = await openView(overrides);
    const root = opened.view.contentEl;
    root.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
    const dropdown = () =>
      root.querySelector<HTMLButtonElement>(".attest-research-mode__dropdown")!;
    await eventually(() => expect(dropdown()).not.toBeNull());
    const button = (label: string) =>
      [...root.querySelectorAll("button")].find((entry) => entry.textContent === label)!;
    const choose = (label: string) => {
      dropdown().click();
      [...document.querySelectorAll<HTMLElement>(".menu .menu-item")]
        .find((item) => item.textContent?.startsWith(label))!
        .click();
      document.querySelector(".menu")!.remove();
    };
    return { ...opened, root, dropdown, button, choose };
  }

  it("keeps the chosen mode through the plan editor and a running turn", async () => {
    const { chat, pending, reference, researchId } = researchPlanChat();
    const runs = gatedResearch();
    const { manager, repository } = createTestSessionManager({
      createResearchService: runs.service,
    });
    await repository.saveChat(chat);
    const stored = async () => (await repository.loadChat(chat.id))!.chatSettings.researchPlanMode;
    const first = await openPlanChat({ sessions: manager, loadSavedChat: async () => chat });

    first.choose("Propose steps");
    await eventually(async () => expect(await stored()).toEqual({ researchId, mode: "propose" }));
    first.button("Edit plan").click();
    expect(first.dropdown()).toBeNull();
    expect(runs.requests).toHaveLength(0);

    first.button("Discard changes").click();
    expect(first.dropdown().textContent).toContain("Propose steps");
    first.button("Start research").click();
    await eventually(() => expect(runs.requests).toHaveLength(1));
    const request = runs.requests[0]!;
    const approval = applyDecision(
      pending,
      {
        researchId,
        decisionId: "decision-1",
        expectedRevision: pending.revision,
        payload: { action: "approve" },
      },
      { now: summary.updatedAt, nextDecisionId: "decision-2" },
    );
    if (!approval.ok) throw new Error(approval.message);
    await request.researchState!.commit(approval.state, pending.revision);
    runs.emit(0, { type: "research", reference: reference(approval.state.revision) });
    await eventually(() => expect(first.dropdown().disabled).toBe(false));
    await eventually(() => expect(first.button("Start research")).toBeUndefined());

    const before = first.dropdown();
    first.choose("Strictly by plan");
    expect(first.dropdown()).not.toBe(before);
    expect(request.researchPlanModeOf!(researchId)).toBe("strict");
    const next = { ...approval.state, revision: approval.state.revision + 1 };
    await request.researchState!.commit(next, approval.state.revision);
    expect(await stored()).toEqual({ researchId, mode: "strict" });
    runs.emit(0, { type: "research", reference: reference(next.revision) });
    const reviewed = {
      ...next,
      revision: next.revision + 1,
      pending: { decisionId: "decision-r", kind: "plan-review" as const, artifactRevision: 1 },
      review: {
        reviewedLevel: 0,
        rounds: 1,
        proposal: { add: [], cancel: [{ branchId: "branch-2", reason: "Settled" }] },
      },
    };
    await request.researchState!.commit(reviewed, next.revision);
    runs.emit(0, { type: "research", reference: reference(reviewed.revision) });
    await eventually(() => expect(first.dropdown()).not.toBeNull());
    first.choose("Propose steps");
    runs.end(0);
    await eventually(async () => expect(await stored()).toEqual({ researchId, mode: "propose" }));
    const box = () =>
      first.root.querySelector<HTMLInputElement>(".attest-research-review__choice input")!;
    await eventually(() => expect(box()).not.toBeNull());
    const unchecked = box();
    unchecked.checked = false;
    unchecked.dispatchEvent(new Event("change"));
    first.choose("Strictly by plan");
    expect(box()).not.toBe(unchecked);
    expect(box().checked).toBe(false);
    first.choose("Propose steps");
    await eventually(async () => expect(await stored()).toEqual({ researchId, mode: "propose" }));
    await first.leaf.detach();
  });

  it("restores the saved plan mode and applies a stale menu to its owning chat", async () => {
    const { chat, pending, researchId } = researchPlanChat();
    const { repository } = createTestSessionManager();
    await repository.saveChat({
      ...chat,
      researchSection: nextResearchSection(null, pending),
      chatSettings: { ...chat.chatSettings, researchPlanMode: { researchId, mode: "propose" } },
    });
    const reloaded = await openPlanChat({
      sessions: createTestSessionManager({ repository }).manager,
      loadSavedChat: async () => (await repository.loadChat(chat.id))!,
    });
    expect(reloaded.dropdown().textContent).toBe("Propose steps");

    const owner = (
      reloaded.view as unknown as { transcriptOptions(): ChatTranscriptOptions }
    ).transcriptOptions().research!;
    reloaded.dropdown().click();
    reloaded.root.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click();
    await eventually(() => expect(reloaded.dropdown()).toBeNull());
    expect(owner.planMode(researchId)).toBe("propose");
    [...document.querySelectorAll<HTMLElement>(".menu .menu-item")]
      .find((item) => item.textContent === "Strictly by plan")!
      .click();
    await eventually(async () =>
      expect((await repository.loadChat(chat.id))!.chatSettings).toMatchObject({
        contextMode: "filter",
        researchPlanMode: { researchId, mode: "strict" },
      }),
    );
    await reloaded.leaf.detach();
  });
});

describe("chat view without a configured chat model", () => {
  function enabledControls(view: AttestChatView): HTMLElement[] {
    return [
      ...view.contentEl.querySelectorAll<
        HTMLButtonElement | HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement
      >("button, textarea, input, select"),
    ].filter((control) => !control.disabled);
  }

  it("offers only the setup button, which opens the wizard", async () => {
    const openSetup = vi.fn();
    const { view, leaf } = await openView({
      getChatModelProfiles: () => [],
      getDefaultChatModelProfileId: () => "",
      openSetup,
    });

    const enabled = enabledControls(view);
    expect(enabled.map((control) => control.className)).toEqual([
      "mod-cta attest-chat__setup-button",
    ]);
    expect(enabled[0].textContent).toBe("Open setup wizard");
    expect(view.contentEl.querySelector(".attest-chat__setup-text")?.textContent).toBe(
      "Set up a chat model to start using Attest.",
    );
    expect(view.contentEl.querySelector(".attest-chat__saved-item")).toBeNull();
    expect(view.contentEl.querySelector(".attest-index-search")).toBeNull();
    enabled[0].click();
    expect(openSetup).toHaveBeenCalledTimes(1);
    await leaf.detach();
  });

  it("keeps the question from starting a run", async () => {
    const createResearchService = vi.fn();
    const { view, leaf } = await openView({
      getChatModelProfiles: () => [],
      getDefaultChatModelProfileId: () => "",
      createResearchService,
    });

    await view.runCommand({ contextPaths: [], question: "Anything?", submit: true });

    expect(createResearchService).not.toHaveBeenCalled();
    await leaf.detach();
  });

  it("becomes usable once a profile exists and the view is redisplayed", async () => {
    let profiles: { id: string; name: string }[] = [];
    const { view, leaf } = await openView({
      getChatModelProfiles: () => profiles,
      getDefaultChatModelProfileId: () => profiles[0]?.id ?? "",
    });
    expect(view.displayedSession?.chatSettings.chatModelProfileId).toBe("");

    profiles = [{ id: "model", name: "Model" }];
    view.redisplay();

    expect(view.contentEl.querySelector(".attest-chat__setup")).toBeNull();
    expect(view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")?.disabled).toBe(
      false,
    );
    expect(view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")?.disabled).toBe(
      false,
    );
    expect(view.displayedSession?.chatSettings.chatModelProfileId).toBe("model");
    await leaf.detach();
  });

  it("selects the wizard model in an empty chat that already had a model", async () => {
    let defaultModel = "old";
    const profiles = [
      { id: "old", name: "Old model" },
      { id: "wizard", name: "Wizard model" },
    ];
    const { view, leaf } = await openView({
      getChatModelProfiles: () => profiles,
      getDefaultChatModelProfileId: () => defaultModel,
    });
    defaultModel = "wizard";
    view.applySetupModel("wizard");

    expect(view.displayedSession?.chatSettings.chatModelProfileId).toBe("wizard");
    expect(
      view.contentEl.querySelector("button.attest-chat__dropdown--model")?.textContent,
    ).toContain("Wizard model");
    await leaf.detach();
  });

  it("keeps the model of an existing conversation after setup", async () => {
    const { view, leaf } = await openView({
      getChatModelProfiles: () => [
        { id: "model", name: "Model" },
        { id: "wizard", name: "Wizard model" },
      ],
    });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => expect(view.displayedSession?.messages.length).toBeGreaterThan(0));

    view.applySetupModel("wizard");

    expect(view.displayedSession?.chatSettings.chatModelProfileId).toBe("model");
    await leaf.detach();
  });

  it("selects the setup model for an existing conversation whose model is unavailable", async () => {
    let profiles = [{ id: "model", name: "Model" }];
    const { view, leaf } = await openView({ getChatModelProfiles: () => profiles });
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-open")?.click();
    await eventually(() => expect(view.displayedSession?.messages.length).toBeGreaterThan(0));

    profiles = [{ id: "wizard", name: "Wizard model" }];
    view.applySetupModel("wizard");

    expect(view.displayedSession?.chatSettings.chatModelProfileId).toBe("wizard");
    expect(
      view.contentEl.querySelector("button.attest-chat__dropdown--model")?.textContent,
    ).toContain("Wizard model");
    await leaf.detach();
  });

  it("treats a suspended profile as configured", async () => {
    const { view, leaf } = await openView({
      getChatModelProfiles: () => [{ id: "model", name: "Model", isSuspended: true }],
    });

    expect(view.contentEl.querySelector(".attest-chat__setup")).toBeNull();
    await leaf.detach();
  });
});

describe("research depth in the replacement window", () => {
  it("opens a stale-plan window and preselects the nearest affordable depth", async () => {
    const runs = gatedResearch();
    const ui = await openPendingPlan({ createResearchService: runs.service });
    const paused = pausedResearch(true);
    const active: ResearchState = {
      ...paused,
      plan: { ...paused.plan!, preset: "conservative", limits: presetLimits("conservative") },
      budget: {
        ...paused.budget!,
        consumed: {
          ...paused.budget!.consumed,
          searches: presetLimits("conservative").searchesTotal + 1,
        },
      },
    };
    ui.replaceState(active);
    ui.view.redisplay();
    ui.button(ui.view.contentEl, "Replan").click();
    expect(runs.requests).toHaveLength(0);
    const radio = (value: string) =>
      ui.modal().querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
    expect(radio("conservative").disabled).toBe(true);
    expect(radio("balanced").checked).toBe(true);
    expect(radio("balanced").closest("label")?.querySelector('[data-icon="check"]')).not.toBeNull();
    expect(ui.modal().textContent).toContain("Collected results are dropped");
    expect(ui.modal().textContent).toContain("Economy is unavailable");
    radio("thorough").click();
    ui.setDraft("Read @run_subagent as text.");
    ui.confirm().click();
    await eventually(() => expect(runs.requests).toHaveLength(1));
    expect(runs.requests[0]).toMatchObject({
      mode: "deep-research",
      forceSubAgent: undefined,
      question: "Regenerate the research plan: Read @run_subagent as text.",
      research: {
        type: "decision",
        decision: {
          payload: {
            action: "replan",
            instruction: "Read @run_subagent as text.",
            preset: "thorough",
          },
        },
      },
    });
    expect(ui.view.displayedSession?.messages.at(-1)?.researchProgress?.mode).toBe("deep-research");
    runs.end(0);
    await ui.leaf.detach();
  });

  it("disables confirmation when every depth is outside the spent budget", async () => {
    const ui = await openPendingPlan();
    const paused = pausedResearch(true);
    ui.replaceState({
      ...paused,
      budget: {
        ...paused.budget!,
        consumed: {
          ...paused.budget!.consumed,
          searches: presetLimits("thorough").searchesTotal + 1,
        },
      },
    });
    ui.view.redisplay();
    ui.button(ui.view.contentEl, "Replan").click();
    expect(ui.modal().querySelectorAll("input:disabled")).toHaveLength(3);
    expect(ui.modal().textContent).toContain("Continue it or cancel it.");
    expect(ui.confirm().disabled).toBe(true);
    await ui.leaf.detach();
  });
});

it("ignores a choice made in the old depth menu while a new chat is loading", async () => {
  const refresh = deferred<SavedChatSummary[]>();
  const listSavedChats = vi
    .fn()
    .mockResolvedValueOnce([summary])
    .mockReturnValueOnce(refresh.promise);
  const { manager: sessions } = createTestSessionManager();
  const { view, leaf } = await openView({
    sessions,
    listSavedChats,
    getChatModelProfiles: () => [{ id: "model", name: "Model", supportsAgentMode: true }],
  });
  const root = view.contentEl;
  const lastMenu = () => [...document.querySelectorAll(".menu")].at(-1)!;
  const pick = (label: string) =>
    [...lastMenu().querySelectorAll<HTMLElement>(".menu-item")].find((element) =>
      element.textContent?.startsWith(label),
    )!;
  const old = view.displayedSession!;
  try {
    root.querySelector<HTMLButtonElement>(".attest-chat__dropdown--research-mode")!.click();
    pick("Deep Research").click();
    const depth = root.querySelector<HTMLButtonElement>(".attest-chat__dropdown--research-depth")!;
    depth.click();
    const economy = pick("Economy");
    sessions.update(old.sessionId, { messages: savedChat.messages });
    (view as unknown as { renderToolbarActions(): void }).renderToolbarActions();
    root.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click();
    await eventually(() => expect(listSavedChats).toHaveBeenCalledTimes(2));
    expect(depth.isConnected).toBe(false);
    expect(view.displayedSession?.sessionId).not.toBe(old.sessionId);
    economy.click();
    expect(view.displayedSession?.chatSettings.researchDepth).toBeUndefined();
    expect(old.chatSettings.researchDepth).toBeUndefined();
  } finally {
    refresh.resolve([summary]);
    await leaf.detach();
  }
});

it("keeps the open sources view on the chat's status through mode, depth and settings changes", async () => {
  let embedding = "first-model";
  const { manager: sessions, repository } = createTestSessionManager();
  await repository.saveChat(savedChat);
  const { view, leaf } = await openView({
    sessions,
    getChatModelProfiles: () => [{ id: "model", name: "Model", supportsAgentMode: true }],
    openChatWebPages: () => ({ pages: fakeChatWebPages(), limitMb: 50 }),
    getChatSourcesStatus: ({ researchMode = "instant", thinkingLevel = "default" }) => ({
      web: { kind: "on", model: `${embedding} ${researchMode} ${thinkingLevel}` },
      vault: { searched: true, indexName: "Index" },
    }),
  });
  const root = view.contentEl;
  const pick = (dropdown: string, label: string) => {
    root.querySelector<HTMLButtonElement>(dropdown)!.click();
    const menu = [...document.querySelectorAll(".menu")].at(-1)!;
    [...menu.querySelectorAll<HTMLElement>(".menu-item")]
      .find((item) => item.textContent?.startsWith(label))!
      .click();
    menu.remove();
  };
  const status = () => document.querySelector(".attest-chat-index__mode")?.textContent;
  root.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
  await eventually(() => expect(view.displayedSession?.chatId).toBe(savedChat.id));

  root.querySelector<HTMLButtonElement>('button[aria-label="Conversation sources"]')!.click();
  expect(status()).toBe("External sources index: on · first-model instant default");
  await eventually(() => {
    expect(document.body.textContent).toContain("No web sources yet.");
    expect(document.body.textContent).toContain("No vault files used yet.");
  });

  pick(".attest-chat__dropdown--research-mode", "Thinking");
  expect(status()).toBe("External sources index: on · first-model thinking default");

  pick(".attest-chat__dropdown--thinking-level", "Economy");
  expect(status()).toBe("External sources index: on · first-model thinking conservative");

  embedding = "second-model";
  view.redisplay();
  expect(status()).toBe("External sources index: on · second-model thinking conservative");
  await leaf.detach();
});

describe("chat view with files from disk", () => {
  it("sends a question only once its files are copied and keeps the chips added since", async () => {
    const store = new FileAttachedFileStore({ fileSystem: new MemoryFileSystem() });
    const research = gatedResearch();
    const { view, leaf, services } = await openView({
      attachedFiles: store,
      createResearchService: research.service,
    });
    const sessions = services.sessions;
    const { sessionId } = view.displayedSession!;
    const start = sessions.start.bind(sessions);
    const started = vi.spyOn(sessions, "start").mockImplementation(async (id, request) => {
      const result = await start(id, request);
      sessions.update(id, {
        attachedContextPaths: [...sessions.getSession(id)!.attachedContextPaths, "later.md"],
      });
      return result;
    });
    const file = new File(["text"], "a.md");
    let release!: () => void;
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => (release = () => resolve(new ArrayBuffer(4)))),
    });
    view.contentEl
      .querySelector<HTMLButtonElement>('button[aria-label="Attach context documents"]')!
      .click();
    const chooser = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(chooser, "files", { value: [file] });
    chooser.dispatchEvent(new Event("change"));
    document.body
      .querySelector<HTMLButtonElement>(".attest-context-picker__actions .mod-cta")!
      .click();

    const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    input.value = "What is in it?";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();

    expect(started).not.toHaveBeenCalled();
    expect(view.contentEl.textContent).toContain("Copying attached files…");
    release();
    await eventually(() => expect(research.requests).toHaveLength(1));
    await settle();

    const session = sessions.getSession(sessionId)!;
    const [sent] = research.requests[0].contextPaths!;
    expect(sent).toMatch(/^attest-file:[^/]+\/a\.md$/);
    expect(session.messages[0]?.contextPaths).toEqual([sent]);
    expect(session.attachedContextPaths).toEqual(["later.md"]);
    research.end(0);
    await leaf.detach();
  });
});
