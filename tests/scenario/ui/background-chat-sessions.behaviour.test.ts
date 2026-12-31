// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App, MarkdownRenderer, View, WorkspaceLeaf, takeNotices } from "../../support/obsidian";
import type { WorkspaceLeaf as ObsidianWorkspaceLeaf } from "obsidian";

import {
  ATTEST_CHAT_VIEW_TYPE,
  AttestChatView,
  type AttestChatViewServices,
} from "@apps/obsidian/ui/chat/AttestChatView";
import { createTranslator } from "@adapters/i18n";
import type { ResearchService, ResearchStreamEvent } from "@application/use-cases/research";
import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchAnswer } from "@core/answer";
import type { SavedChat, SavedChatSummary } from "@core/chat/savedChat";
import { createTestSessionManager } from "../../support/chatSessions";
import {
  advanceTime,
  installObsidianDomHelpers,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { settle } from "../../support/async";

interface Gate {
  emit(event: ResearchStreamEvent): void;
  end(): void;
}

function answerFor(text: string): ResearchAnswer {
  return {
    question: "Question?",
    answer: text,
    citations: [],
    followUpQuestions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function createGatedService(gates: Gate[], requests: ResearchRequest[]): () => ResearchService {
  return () =>
    ({
      answer: (request: ResearchRequest) => {
        requests.push(request);
        const queue: ResearchStreamEvent[] = [];
        let notify: (() => void) | null = null;
        let ended = false;
        gates.push({
          emit: (event) => {
            queue.push(event);
            notify?.();
          },
          end: () => {
            ended = true;
            notify?.();
          },
        });
        return (async function* stream() {
          while (true) {
            while (queue.length > 0) yield queue.shift()!;
            if (ended) return;
            await new Promise<void>((resolve) => {
              notify = () => {
                notify = null;
                resolve();
              };
            });
          }
        })();
      },
    }) as unknown as ResearchService;
}

function createHarness() {
  const gates: Gate[] = [];
  const requests: ResearchRequest[] = [];
  const { manager, repository } = createTestSessionManager({
    createResearchService: createGatedService(gates, requests),
  });
  const app = new App();
  const services: AttestChatViewServices = {
    createResearchService: () => {
      throw new Error("The view must not create a research service.");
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
    sessions: manager,
    listSavedChats: () => repository.listChats(),
    loadSavedChat: (id) => repository.loadChat(id),
    renameSavedChat: async (id, title) => {
      await repository.renameChat(id, title);
    },
    setSavedChatFavorite: async (id, isFavorite) => {
      await repository.setChatFavorite(id, isFavorite);
    },
    getTranslator: () => createTranslator("en"),
    isDebugMode: () => false,
    shouldIncludeActiveFileContext: () => false,
  };
  app.workspace.registerViewFactory(
    ATTEST_CHAT_VIEW_TYPE,
    (leaf) =>
      new AttestChatView(leaf as unknown as ObsidianWorkspaceLeaf, services) as unknown as View,
  );

  return { app, manager, repository, services, gates, requests };
}

async function openLeaf(app: App): Promise<{ leaf: WorkspaceLeaf; view: AttestChatView }> {
  const leaf = app.workspace.createLeaf();
  await leaf.setViewState({ type: ATTEST_CHAT_VIEW_TYPE, active: true });
  return { leaf, view: leaf.view as unknown as AttestChatView };
}

async function ask(view: AttestChatView, question: string): Promise<void> {
  const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input");
  input!.value = question;
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  view.contentEl
    .querySelector<HTMLFormElement>(".attest-chat__form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
}

function submitWithoutSettling(view: AttestChatView, question: string): void {
  const input = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input");
  input!.value = question;
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  view.contentEl
    .querySelector<HTMLFormElement>(".attest-chat__form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function newChat(view: AttestChatView): void {
  view.contentEl.querySelector<HTMLButtonElement>('[aria-label^="New chat"]')?.click();
}

async function openHistory(view: AttestChatView): Promise<HTMLElement> {
  historyButton(view).click();
  await settle();
  return view.contentEl.querySelector<HTMLElement>(".attest-chat__history-popover")!;
}

function historyButton(view: AttestChatView): HTMLButtonElement {
  return view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__icon-button")[0];
}

function rowFor(popover: HTMLElement, title: string): HTMLElement {
  const row = Array.from(popover.querySelectorAll<HTMLElement>(".attest-chat__saved-row")).find(
    (candidate) =>
      candidate.querySelector(".attest-chat__saved-title")?.textContent?.includes(title) === true,
  );
  if (!row) throw new Error(`No chat row titled "${title}".`);
  return row;
}

beforeEach(() => {
  installObsidianDomHelpers();
  takeNotices();
});

afterEach(() => {
  restoreDomTimers();
  resetDom();
  vi.restoreAllMocks();
});

describe("background chat sessions", () => {
  it("refreshes the run metrics on a metrics-only change and renders them again after the view is reopened", async () => {
    useDomFakeTimers();
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    const metric = (key: string) =>
      view.contentEl.querySelector<HTMLElement>(`[data-metric="${key}"]`)!;
    await ask(view, "Question");
    expect(metric("in").textContent).toBe("0");

    harness.requests[0].onRunMetrics!({
      inputTokens: 700,
      outputTokens: 20,
      cachedInputTokens: 0,
      requests: 1,
    });
    expect(metric("in").hidden).toBe(false);
    await advanceTime(2000);
    expect(metric("in").textContent).toBe("700");

    await view.onClose();
    await advanceTime(5000);
    expect(pendingTimerCount()).toBe(0);
    await view.onOpen();
    expect(view.contentEl.querySelectorAll("[data-metric]")).toHaveLength(5);
    expect(metric("in").hidden).toBe(false);

    await leaf.detach();
  });

  it("keeps both runs alive across a chat switch and never mixes their output", async () => {
    useDomFakeTimers();
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);

    await ask(view, "First question");
    newChat(view);
    await settle();
    await ask(view, "Second question");

    harness.gates[0].emit({ type: "delta", content: "Background text" });
    harness.gates[1].emit({ type: "delta", content: "Foreground text" });
    await settle();
    await advanceTime(500);

    expect(view.contentEl.textContent).toContain("Foreground text");
    expect(view.contentEl.textContent).not.toContain("Background text");
    expect(harness.requests[0].signal?.aborted).toBe(false);
    expect(harness.requests[1].signal?.aborted).toBe(false);
    expect(
      harness.manager.listSessions().filter((session) => session.status === "running"),
    ).toHaveLength(2);

    await leaf.detach();
  });

  it("paces the streamed answer frame by frame and stops once the run completes, is stopped or the view closes", async () => {
    useDomFakeTimers();
    const render = vi.spyOn(MarkdownRenderer, "render");
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    const text = "word ".repeat(36).trim();
    const framesIn = async (ms: number) => {
      const before = render.mock.calls.length;
      await advanceTime(ms);
      return render.mock.calls.length - before;
    };
    const fadedCount = () => view.contentEl.querySelectorAll(".attest-chat__tail-char").length;

    await ask(view, "Question");
    harness.gates[0].emit({ type: "delta", content: text });
    await settle();
    await advanceTime(100);
    expect(await framesIn(100)).toBeGreaterThan(1);
    expect(fadedCount()).toBeGreaterThan(0);

    harness.gates[0].emit({ type: "complete", answer: answerFor(text) });
    harness.gates[0].end();
    await settle();
    await advanceTime(100);
    expect(await framesIn(1000)).toBeGreaterThan(0);
    expect(await framesIn(2000)).toBe(0);
    expect(fadedCount()).toBe(0);
    expect(view.contentEl.querySelector(".attest-chat__answer-content")!.textContent).toBe(text);

    await ask(view, "Again");
    harness.gates[1].emit({ type: "delta", content: text });
    await settle();
    await advanceTime(100);
    expect(await framesIn(100)).toBeGreaterThan(1);
    rowFor(await openHistory(view), "Question")
      .querySelector<HTMLButtonElement>(".attest-chat__session-stop")!
      .click();
    harness.gates[1].end();
    await settle();
    await advanceTime(100);
    expect(await framesIn(1000)).toBeGreaterThan(0);
    expect(await framesIn(2000)).toBe(0);
    expect(fadedCount()).toBe(0);

    await ask(view, "Third");
    harness.gates[2].emit({ type: "delta", content: text });
    await settle();
    await advanceTime(100);
    await leaf.detach();
    expect(await framesIn(2000)).toBe(0);
  });

  it("shows a spinner and a Stop control for every non-terminal chat row", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    newChat(view);
    await settle();
    await ask(view, "Second question");

    const popover = await openHistory(view);
    const rows = popover.querySelectorAll(".attest-chat__saved-row");

    expect(rows).toHaveLength(2);
    for (const row of Array.from(rows)) {
      expect(row.querySelector(".attest-chat-session-spinner")).not.toBeNull();
      const stop = row.querySelector<HTMLButtonElement>(".attest-chat__session-stop");
      expect(stop?.disabled).toBe(false);
      expect(stop?.getAttribute("aria-label")).toContain("Stop the run in");
      expect(row.querySelector(".attest-chat__saved-action--delete")).toBeNull();
      expect(row.querySelector(".attest-chat__saved-action")).not.toBeNull();
    }

    await leaf.detach();
  });

  it("stops only the chat whose Stop control was pressed and keeps the selection", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const backgroundSession = view.displayedSession!;
    newChat(view);
    await settle();
    await ask(view, "Second question");
    const selectedSession = view.displayedSession!;

    const popover = await openHistory(view);
    rowFor(popover, "First question")
      .querySelector<HTMLButtonElement>(".attest-chat__session-stop")!
      .click();
    harness.gates[0].end();
    await settle();

    expect(backgroundSession.status).toBe("interrupted");
    expect(selectedSession.status).toBe("running");
    expect(view.displayedSession).toBe(selectedSession);
    expect(harness.requests[1].signal?.aborted).toBe(false);

    await leaf.detach();
  });

  it("replaces the spinner of a completed background chat with a green dot", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    newChat(view);
    await settle();
    await ask(view, "Second question");

    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    const popover = await openHistory(view);
    const row = rowFor(popover, "First question");

    expect(row.querySelector(".attest-chat-session-spinner")).toBeNull();
    expect(row.querySelector(".attest-chat__session-dot")?.getAttribute("data-status")).toBe(
      "completed",
    );
    expect(row.querySelector(".attest-chat__session-stop")).toBeNull();

    row.querySelector<HTMLButtonElement>(".attest-chat__saved-open")!.click();
    await settle();
    const reopened = await openHistory(view);

    expect(
      rowFor(reopened, "First question").querySelector(".attest-chat__session-dot"),
    ).toBeNull();

    await leaf.detach();
  });

  it("reports running and unread counts on the Chats history button", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);

    expect(
      historyButton(view).querySelector<HTMLElement>(".attest-chat__history-activity-spinner")
        ?.classList,
    ).toContain("is-hidden");

    await ask(view, "First question");
    newChat(view);
    await settle();
    await ask(view, "Second question");
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    const button = historyButton(view);
    expect(
      button.querySelector<HTMLElement>(".attest-chat__history-activity-spinner")?.classList,
    ).not.toContain("is-hidden");
    expect(
      button.querySelector<HTMLElement>(".attest-chat__history-activity-dot")?.classList,
    ).not.toContain("is-hidden");
    expect(button.getAttribute("aria-label")).toBe("Chats history — 1 running, 1 completed unread");

    await leaf.detach();
  });

  it("clears the unread marker only when the completed chat is selected", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const completedSession = view.displayedSession!;
    newChat(view);
    await settle();
    await ask(view, "Second question");
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    const popover = await openHistory(view);
    expect(completedSession.unreadCompletion).toBe(true);

    rowFor(popover, "First question")
      .querySelector<HTMLButtonElement>(".attest-chat__saved-open")!
      .click();
    await settle();

    expect(completedSession.unreadCompletion).toBe(false);
    expect((await harness.repository.loadChat(completedSession.chatId!))?.unreadCompletion).toBe(
      false,
    );

    await leaf.detach();
  });

  it("refuses a stale delete click on a chat whose run has since started", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const session = view.displayedSession!;
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();
    newChat(view);
    await settle();

    const popover = await openHistory(view);
    const deleteButton = rowFor(popover, "First question").querySelector<HTMLButtonElement>(
      ".attest-chat__saved-action--delete",
    )!;

    await harness.manager.start(session.sessionId, {
      question: "Second question",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    });
    await settle();
    takeNotices();
    deleteButton.click();
    await settle();

    expect(await harness.repository.loadChat(session.chatId!)).not.toBeNull();
    expect(takeNotices().map((notice) => notice.message)).toContain(
      "A running chat cannot be deleted.",
    );

    await leaf.detach();
  });

  it("keeps a run alive when its tab closes while it starts and shows its progress on reopen", async () => {
    const harness = createHarness();
    const first = await openLeaf(harness.app);
    submitWithoutSettling(first.view, "First question");

    await first.leaf.detach();
    await settle();
    harness.gates[0].emit({ type: "delta", content: "Streamed while closed" });
    await settle();

    expect(harness.requests[0].signal?.aborted).toBe(false);
    expect(
      harness.manager.listSessions().filter((session) => session.status === "running"),
    ).toHaveLength(1);

    const second = await openLeaf(harness.app);
    await settle();

    expect(second.view.contentEl.textContent).toContain("Streamed while closed");
    await second.leaf.detach();
  });

  it("persists a background completion with no view attached", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const session = view.displayedSession!;
    await leaf.detach();

    harness.gates[0].emit({ type: "complete", answer: answerFor("Done in the background") });
    harness.gates[0].end();
    await settle();

    const saved: SavedChat | null = await harness.repository.loadChat(session.chatId!);
    expect(saved?.lastRun).toMatchObject({ status: "completed" });
    expect(saved?.unreadCompletion).toBe(true);
    expect(saved?.messages.at(-1)?.content).toBe("Done in the background");
  });

  it("starts a new chat without touching the running one", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const running = view.displayedSession!;

    newChat(view);
    await settle();

    expect(running.status).toBe("running");
    expect(harness.requests[0].signal?.aborted).toBe(false);
    expect(view.displayedSession).not.toBe(running);
    expect(view.contentEl.querySelector(".attest-chat__message")).toBeNull();

    const summaries: SavedChatSummary[] = await harness.repository.listChats();
    expect(summaries.map((summary) => summary.id)).toContain(running.chatId);

    await leaf.detach();
  });

  it("disables the composer of a running chat and turns Submit into Stop", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);

    await ask(view, "First question");

    const textarea = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    const submit = view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")!;
    expect(textarea.disabled).toBe(true);
    expect(submit.dataset.mode).toBe("stop");

    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    expect(view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!.disabled).toBe(
      false,
    );
    expect(
      view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__submit")!.dataset.mode,
    ).toBe("ask");

    await leaf.detach();
  });

  it("keeps each chat's unsent draft with its own session", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    const firstSession = view.displayedSession!;
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    const textarea = view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!;
    textarea.value = "unsent thought";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    newChat(view);
    await settle();
    expect(view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!.value).toBe(
      "",
    );

    const popover = await openHistory(view);
    rowFor(popover, "First question")
      .querySelector<HTMLButtonElement>(".attest-chat__saved-open")!
      .click();
    await settle();

    expect(view.displayedSession).toBe(firstSession);
    expect(view.contentEl.querySelector<HTMLTextAreaElement>(".attest-chat__input")!.value).toBe(
      "unsent thought",
    );

    await leaf.detach();
  });

  it("reports a failed run through a notice and the chat row", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "Failing question");
    const session = view.displayedSession!;

    harness.gates[0].emit({ type: "delta", content: "Partial" });
    await settle();
    takeNotices();
    harness.gates[0].emit(null as never);
    await settle();

    expect(session.status).toBe("failed");
    expect(takeNotices().length).toBeGreaterThan(0);

    const popover = await openHistory(view);
    expect(
      rowFor(popover, "Failing question")
        .querySelector(".attest-chat__session-dot")
        ?.getAttribute("data-status"),
    ).toBe("failed");

    await leaf.detach();
  });

  it("shows localized run states and clears the line when another chat opens", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    const state = () => view.contentEl.querySelector<HTMLElement>(".attest-chat__status-state")!;
    const metrics = () =>
      view.contentEl.querySelector<HTMLElement>(".attest-chat__status-metrics")!;
    expect(state().textContent).toBe("");
    expect(metrics().getAttribute("aria-label")).toBe("Run metrics");

    harness.services.getTranslator = () => createTranslator("fr");
    view.redisplay();
    expect(metrics().getAttribute("aria-label")).toBe("Mesures de l’exécution");
    harness.services.getTranslator = () => createTranslator("en");

    await ask(view, "First question");
    harness.gates[0].emit({ type: "status", message: "Searching the index" });
    await settle();
    expect(state().querySelector(".attest-chat__wave")?.getAttribute("aria-label")).toBe(
      "Thinking",
    );

    harness.gates[0].emit({
      type: "research-activity",
      activity: {
        researchId: "research-1",
        at: 0,
        stage: "writing",
        stages: {},
        step: { kind: "writing", words: 12, headings: [] },
        budget: { activeMs: 0, modelRounds: 0, branchAttempts: 0 },
      },
    });
    await settle();
    expect(state().querySelector(".attest-chat__wave")?.getAttribute("aria-label")).toBe(
      "Writing the report · 12 words",
    );

    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();

    expect(state().textContent).toContain("Done");

    newChat(view);
    await settle();
    await ask(view, "Second question");
    const popover = await openHistory(view);
    rowFor(popover, "First question")
      .querySelector<HTMLButtonElement>(".attest-chat__saved-open")!
      .click();
    await settle();
    expect(view.displayedSession?.status).toBe("completed");
    expect(state().textContent).toBe("");
    await leaf.detach();
  });

  it("keeps the line out of the waiting state while stream events keep arriving", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    const state = () => view.contentEl.querySelector<HTMLElement>(".attest-chat__status-state")!;
    useDomFakeTimers();
    await ask(view, "First question");

    for (let tick = 0; tick < 3; tick += 1) {
      await advanceTime(2000);
      harness.gates[0].emit({ type: "delta", content: "text" });
      await settle();
    }
    expect(state().dataset.kind).toBe("running");

    await advanceTime(4000);
    expect(state().dataset.kind).toBe("waiting");
    await leaf.detach();
  });

  it("names the chat when a background run fails", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "Background question");
    newChat(view);
    await settle();
    await ask(view, "Foreground question");
    takeNotices();

    harness.gates[0].emit(null as never);
    await settle();

    expect(
      takeNotices()
        .map((notice) => notice.message)
        .join("\n"),
    ).toContain("Background question:");

    await leaf.detach();
  });
  it("starts a submission in the chat it came from when New Chat lands mid-save", async () => {
    const harness = createHarness();
    const { leaf, view } = await openLeaf(harness.app);
    await ask(view, "First question");
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();
    const origin = view.displayedSession!;

    let releaseSave = (): void => {};
    const held = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const saveChat = harness.repository.saveChat.bind(harness.repository);
    vi.spyOn(harness.repository, "saveChat").mockImplementationOnce(async (input) => {
      await held;
      return saveChat(input);
    });

    submitWithoutSettling(view, "Second question");
    await Promise.resolve();
    newChat(view);
    await settle();
    releaseSave();
    await settle();

    expect(harness.requests[1]?.question).toBe("Second question");
    expect(origin.status).toBe("running");
    expect(view.displayedSession!.sessionId).not.toBe(origin.sessionId);
    expect(view.displayedSession!.messages).toEqual([]);

    await leaf.detach();
  });

  it("keeps each leaf on its own chat when another leaf switches away", async () => {
    const harness = createHarness();
    const first = await openLeaf(harness.app);
    await ask(first.view, "First question");
    harness.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    harness.gates[0].end();
    await settle();
    const firstSession = first.view.displayedSession!;

    const second = await openLeaf(harness.app);
    await settle();
    newChat(second.view);
    await settle();

    expect(first.view.displayedSession).toBe(firstSession);
    expect(second.view.displayedSession).not.toBe(firstSession);

    await ask(first.view, "Follow-up question");

    expect(firstSession.status).toBe("running");
    expect(second.view.displayedSession!.messages).toEqual([]);

    await first.leaf.detach();
    await second.leaf.detach();
  });
});
