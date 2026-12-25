// @vitest-environment happy-dom

import { AttachmentMoveError } from "@application/use-cases/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResearchQuestionController } from "@apps/obsidian/ui/chat/research/ResearchQuestionController";
import type { ResearchQuestionControllerOptions } from "@apps/obsidian/ui/chat/research/ResearchQuestionController";
import type { ChatRunRequest, ChatRunStartResult } from "@application/use-cases/chat";
import type { ResearchService } from "@application/use-cases/research";
import type { ChatDisplayMessage } from "@core/conversation";
import { createTranslator } from "@adapters/i18n";
import { estimateResearchRequestTokens, IMAGE_TOKEN_ESTIMATE } from "@core/research";
import { chatHistoryForPrompt, shouldCompactForContext } from "@application/use-cases/chat";
import { clarificationAllowed } from "@application/use-cases/research/clarificationTool";
import { renderClarificationCard } from "@apps/obsidian/ui/chat/clarificationCard";
import { ClarificationDrafts } from "@apps/obsidian/ui/chat/clarificationDrafts";
import {
  MAX_RESEARCH_TEXT_CHARS,
  emptyBudgetState,
  presetLimits,
  type ResearchSectionView,
} from "@core/research/deepResearch";
import { pendingResearch, researchPlan } from "../../support/deepResearch";
import { takeNotices } from "../../support/obsidian";
import {
  installObsidianDomHelpers,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";

const t = createTranslator("en").t;

interface Harness {
  controller: ResearchQuestionController;
  messages: () => ChatDisplayMessage[];
  requests: ChatRunRequest[];
  statuses: (string | null)[];
  stops: number;
  questionInput: () => string;
}

function createHarness(overrides: Partial<ResearchQuestionControllerOptions> = {}): Harness {
  let messages: ChatDisplayMessage[] = [];
  let questionInput = "Question?";
  let running = false;
  const requests: ChatRunRequest[] = [];
  const statuses: (string | null)[] = [];
  const harness = { stops: 0 } as Harness;

  const options: ResearchQuestionControllerOptions = {
    getSessionId: () => "session-1",
    isSessionDisplayed: () => true,
    getQuestionInput: () => questionInput,
    clearQuestionInput: () => {
      questionInput = "";
    },
    getMessages: () => messages,
    getResearchMode: () => "instant",
    getResearchState: () => ({ status: "ready", active: null, history: [] }),
    setMessages: (_sessionId, next) => {
      messages = next;
    },
    getModelInputValue: () => "",
    getCurrentModel: () => "model-id",
    getCurrentModelLabel: () => "Model Label",
    getContextLimitTokens: () => undefined,
    getReservedOutputTokens: () => undefined,
    isRunning: () => running,
    updateChatModel: async () => {},
    saveCurrentChat: async () => {},
    createResearchService: () => ({}) as unknown as ResearchService,
    startRun: async (_sessionId, request): Promise<ChatRunStartResult> => {
      requests.push(request);
      running = true;
      return { started: true };
    },
    stopRun: () => {
      harness.stops += 1;
    },
    getActiveFilePath: () => undefined,
    shouldIncludeActiveFileContext: () => false,
    shouldIncludeContextDiagnostics: () => false,
    getContextPaths: () => [],
    getAttachedPaths: () => [],
    clearContextPaths: () => {},
    getSearchUnavailableMessage: () => null,
    setEditingMessageIndex: () => {},
    setProgressStatus: (message) => {
      statuses.push(message);
    },
    renderMessages: () => {},
    t,
    ...overrides,
  };

  Object.assign(harness, {
    controller: new ResearchQuestionController(options),
    messages: () => messages,
    requests,
    statuses,
    questionInput: () => questionInput,
  });
  return harness;
}

beforeEach(() => {
  useDomFakeTimers();
  takeNotices();
});

afterEach(() => {
  restoreDomTimers();
  resetDom();
});

describe("ResearchQuestionController submission", () => {
  it("hands the question and its capture-time context to the session manager", async () => {
    const harness = createHarness({
      getContextPaths: () => ["notes/a.md"],
      getActiveFilePath: () => "notes/open.md",
      shouldIncludeActiveFileContext: () => true,
    });

    await harness.controller.submitQuestion();

    expect(harness.requests).toEqual([
      {
        question: "Question?",
        chatHistory: [],
        appendQuestion: true,
        contextPaths: ["notes/a.md"],
        activeFilePath: "notes/open.md",
        includeActiveFile: true,
        includeContextDiagnostics: false,
        modelLabel: "Model Label",
      },
    ]);
    expect(harness.questionInput()).toBe("");
  });

  it("keeps the active file snapshot when model selection is asynchronous", async () => {
    let activeFilePath = "notes/old.md";
    let includeActiveFile = true;
    const harness = createHarness({
      getActiveFilePath: () => activeFilePath,
      shouldIncludeActiveFileContext: () => includeActiveFile,
      updateChatModel: async () => {
        activeFilePath = "notes/new.md";
        includeActiveFile = false;
      },
    });

    await harness.controller.submitQuestion();

    expect(harness.requests[0]).toMatchObject({
      activeFilePath: "notes/old.md",
      includeActiveFile: true,
    });
  });

  it("does not submit twice while a run is active", async () => {
    const harness = createHarness();

    await harness.controller.submitQuestion();
    await harness.controller.submitQuestion();

    expect(harness.requests).toHaveLength(1);
  });

  it("keeps the question and reports the failure when the run cannot start", async () => {
    const harness = createHarness({
      startRun: async () => ({ started: false, error: new Error("disk full") }),
    });

    await harness.controller.submitQuestion();

    expect(harness.questionInput()).toBe("Question?");
    expect(harness.statuses.at(-1)).toBe("The chat could not be saved, so the run did not start.");
    expect(takeNotices().map((notice) => notice.message)).toContain(
      "The chat could not be saved, so the run did not start.",
    );

    const moving = createHarness({
      startRun: async () => ({ started: false, error: new AttachmentMoveError() }),
    });
    await moving.controller.submitQuestion();
    expect(moving.statuses.at(-1)).toBe(
      "The attached files could not be moved into this chat, so the question was not sent. Try again.",
    );
  });

  it("refuses to start when search is unavailable", async () => {
    const harness = createHarness({
      getSearchUnavailableMessage: () => "Index this profile first.",
    });

    await harness.controller.submitQuestion();

    expect(harness.requests).toEqual([]);
  });

  it("rejects a question that cannot fit the context window", async () => {
    const harness = createHarness({
      getContextLimitTokens: () => 1,
      getQuestionInput: () => "A very long question that will never fit into a single token.",
    });

    await harness.controller.submitQuestion();

    expect(harness.requests).toEqual([]);
    expect(harness.statuses.at(-1)).toBe(
      "The current chat is too long for the selected model context window.",
    );
  });

  it("checks a clarification reply against the context window and keeps its Thinking turn", async () => {
    const reply = { answers: { "question-1": "Postgres" }, skipped: false };
    let limit = 1;
    const harness = createHarness({ getContextLimitTokens: () => limit });

    await expect(harness.controller.submitClarificationReply("Answers", reply)).resolves.toEqual({
      started: false,
      reason: "The current chat is too long for the selected model context window.",
    });
    expect(harness.requests).toEqual([]);
    expect(takeNotices()).toEqual([]);

    limit = 100_000;
    await expect(harness.controller.submitClarificationReply("Answers", reply)).resolves.toEqual({
      started: true,
    });
    expect(harness.requests[0]).toMatchObject({
      question: "Answers",
      thinking: true,
      clarificationReply: reply,
    });
  });

  it("forwards a stop request to the session manager", () => {
    const harness = createHarness();

    harness.controller.stopRunningQuestion();

    expect(harness.stops).toBe(1);
  });

  it("rewrites an edited question in place and reruns it without appending, after its files are copied", async () => {
    const messages: ChatDisplayMessage[] = [
      { role: "user", content: "Old question", createdAt: "2026-01-01T00:00:00.000Z" },
    ];
    const chips: string[] = [];
    let copied!: () => void;
    let copying: Promise<void> | undefined = new Promise<void>((resolve) => {
      copied = () => {
        chips.push("attest-file:one/a.md");
        copying = undefined;
        resolve();
      };
    });
    const clearContextPaths = vi.fn();
    const harness = createHarness({
      settleContextPaths: () => copying,
      getAttachedPaths: () => chips,
      getContextPaths: () => [...chips],
      clearContextPaths,
      getMessages: () => messages,
      setMessages: (_sessionId, next) => {
        messages.splice(0, messages.length, ...next);
      },
    });

    const submitting = harness.controller.submitEditedQuestion(0, "New question");
    await harness.controller.submitEditedQuestion(0, "Second press");

    expect(harness.requests).toEqual([]);
    expect(harness.statuses.at(-1)).toBe("Copying attached files…");
    copied();
    await submitting;

    expect(messages[0]?.content).toBe("New question");
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]).toMatchObject({
      question: "New question",
      appendQuestion: false,
      contextPaths: ["attest-file:one/a.md"],
    });
    expect(clearContextPaths).toHaveBeenNthCalledWith(1, "session-1", ["attest-file:one/a.md"]);
  });
});

describe("ResearchQuestionController pictures", () => {
  it("sends the composer's pictures, counts them, keeps a question's own on edit and refuses a blind model", async () => {
    const picture = (id: string) => ({
      id,
      chatImage: id,
      mimeType: "image/png" as const,
      width: 4,
      height: 3,
      bytes: 9,
    });
    const messages: ChatDisplayMessage[] = [
      { role: "user", content: "Old", createdAt: "t", attachments: [picture("kept")] },
    ];
    let pending = [picture("new")];
    const textOnly = estimateResearchRequestTokens({
      question: "Question?",
      chatHistory: chatHistoryForPrompt(messages),
      evidence: [],
      maxEvidenceItems: 0,
    });
    let limit: number | undefined = textOnly + IMAGE_TOKEN_ESTIMATE - 1;
    let refusal: string | null = null;
    const clearAttachments = vi.fn(() => {
      pending = [];
    });
    const getImageRefusal = vi.fn(() => refusal);
    const harness = createHarness({
      isRunning: () => false,
      getQuestionInput: () => "Question?",
      getMessages: () => messages,
      getContextLimitTokens: () => limit,
      getAttachments: () => pending,
      clearAttachments,
      getImageRefusal,
    });
    const sent = () => harness.requests.map((request) => request.attachments);

    await harness.controller.submitQuestion();
    expect(sent()).toEqual([]);
    limit = textOnly + IMAGE_TOKEN_ESTIMATE;
    await harness.controller.submitQuestion();
    expect(sent()).toEqual([[picture("new")]]);
    expect(clearAttachments).toHaveBeenCalledExactlyOnceWith("session-1", [picture("new")]);

    limit = undefined;
    pending = [picture("next")];
    await harness.controller.submitEditedQuestion(0, "In place");
    messages.push({ role: "assistant", content: "A", createdAt: "t" });
    await harness.controller.submitEditedQuestion(0, "Again");
    expect(sent().slice(1)).toEqual([[picture("kept")], [picture("kept")]]);
    expect(clearAttachments).toHaveBeenCalledOnce();

    await harness.controller.submitClarificationReply("Yes", {
      cardId: "c",
      skipped: true,
    } as never);
    expect(sent()[3]).toEqual([picture("next")]);
    expect(getImageRefusal).toHaveBeenLastCalledWith("model-id", "thinking");

    pending = [picture("waiting")];
    await harness.controller.submitResearchTurn(
      { type: "start", preset: "conservative" } as never,
      "Start",
    );
    expect([sent().length, sent()[4], pending]).toEqual([5, undefined, [picture("waiting")]]);

    pending = [picture("late")];
    getImageRefusal.mockReturnValueOnce(null).mockReturnValueOnce("Refused at the send.");
    await harness.controller.submitQuestion();
    expect(harness.requests).toHaveLength(5);

    refusal = "No pictures here.";
    await harness.controller.submitEditedQuestion(0, "Blind edit");
    await harness.controller.submitQuestion();
    expect(harness.requests).toHaveLength(5);
    expect(takeNotices().map((notice) => notice.message)).toContain("No pictures here.");
    expect(pending).toEqual([picture("late")]);
  });
});

describe("ResearchQuestionController card turns waiting for files", () => {
  it("sends a clarification reply and a research card turn with the model chosen at the press", async () => {
    let model = "model-of-chat-a";
    let copied!: () => void;
    let copying: Promise<void> | undefined;
    const sent: string[] = [];
    const harness = createHarness({
      settleContextPaths: () => copying,
      getModelInputValue: () => model,
      isRunning: () => false,
      updateChatModel: async (_sessionId, next) => {
        sent.push(next);
      },
    });
    const hold = () => {
      model = "model-of-chat-a";
      copying = new Promise<void>((resolve) => {
        copied = () => {
          copying = undefined;
          resolve();
        };
      });
    };
    const release = () => {
      model = "model-of-chat-b";
      copied();
    };

    hold();
    const reply = harness.controller.submitClarificationReply("Answers", {
      answers: {},
      skipped: true,
    });
    release();
    await reply;
    hold();
    const turn = harness.controller.submitResearchTurn(
      { type: "start", preset: "conservative" } as never,
      "Start",
    );
    expect(harness.requests).toHaveLength(1);
    release();
    await turn;

    expect(harness.requests).toHaveLength(2);
    expect(sent).toEqual(["model-of-chat-a", "model-of-chat-a"]);
  });
});

describe("ResearchQuestionController compaction", () => {
  it("keeps a card reply linked to its card when automatic compaction fires", async () => {
    installObsidianDomHelpers();
    const at = "2026-01-01T00:00:00.000Z";
    const card: ChatDisplayMessage = {
      role: "assistant",
      content: "",
      createdAt: at,
      answer: {
        question: "Q",
        answer: "",
        citations: [],
        followUpQuestions: [],
        createdAt: at,
        clarification: {
          questions: [{ questionId: "question-1", prompt: "Which database?", suggestions: [] }],
        },
      },
    };
    let messages: ChatDisplayMessage[] = [
      ...Array.from({ length: 7 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: "Long history entry. ".repeat(60),
        createdAt: at,
      })),
      card,
    ];
    const reply = { answers: { "question-1": "Postgres" }, skipped: false };
    const harness = createHarness({
      getMessages: () => messages,
      setMessages: (_sessionId, next) => {
        messages = next;
      },
      getContextLimitTokens: () => 2800,
      createResearchService: () =>
        ({
          summarizeChatHistoryForCompaction: async () => ({
            userGoals: [],
            decisions: [],
            unresolvedQuestions: [],
            citedSourcesAlreadyUsed: [],
          }),
        }) as unknown as ResearchService,
    });

    await harness.controller.submitClarificationReply("Answers", reply);

    expect(messages.some((message) => message.content === t("chat.compact.automaticMessage"))).toBe(
      true,
    );
    expect(clarificationAllowed(chatHistoryForPrompt(harness.requests[0]!.chatHistory))).toBe(
      false,
    );
    const stored = messages.find((message) => message.answer?.clarification)!;
    const host = document.createElement("div");
    renderClarificationCard(
      host,
      stored,
      [...messages, { role: "user", content: "Answers", createdAt: at, clarificationReply: reply }],
      {
        t,
        running: false,
        onReply: async () => ({ started: true }),
        drafts: new ClarificationDrafts(),
        requestRedisplay: () => {},
      },
    );
    expect(host.textContent).toContain("Postgres");
  });

  it("reports that there is nothing to compact", async () => {
    const harness = createHarness({ getQuestionInput: () => "/compact" });

    await harness.controller.submitQuestion();

    expect(harness.requests).toEqual([]);
    expect(harness.statuses.at(-1)).toBe("There is not enough older chat history to compact.");
  });
});

describe("ResearchQuestionController running state", () => {
  it("mirrors the manager's running state", () => {
    const running = vi.fn(() => true);
    const harness = createHarness({ isRunning: running });

    expect(harness.controller.isRunning()).toBe(true);
    expect(running).toHaveBeenCalled();
  });
  it("finishes a compacted submission in the chat it was captured from", async () => {
    let sessionId = "session-a";
    let questionInput = "First question";
    const messages: Record<string, ChatDisplayMessage[]> = {
      "session-a": Array.from({ length: 8 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: "Long history entry. ".repeat(60),
        createdAt: `2026-01-01T00:00:0${index}.000Z`,
      })),
      "session-b": [],
    };
    let releaseSummary = (): void => {};
    const summarized = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    const startedIn: string[] = [];

    const harness = createHarness({
      getSessionId: () => sessionId,
      getQuestionInput: () => questionInput,
      getMessages: (id) => messages[id] ?? [],
      setMessages: (id, next) => {
        messages[id] = next;
      },
      getContextLimitTokens: () => 2800,
      createResearchService: () =>
        ({
          summarizeChatHistoryForCompaction: async () => {
            await summarized;
            return {
              userGoals: ["Keep the decision"],
              decisions: [],
              unresolvedQuestions: [],
              citedSourcesAlreadyUsed: [],
            };
          },
        }) as unknown as ResearchService,
      startRun: async (id, request): Promise<ChatRunStartResult> => {
        startedIn.push(id);
        harness.requests.push(request);
        return { started: true };
      },
    });

    const submission = harness.controller.submitQuestion();
    await Promise.resolve();
    sessionId = "session-b";
    questionInput = "Unsent draft of the other chat";
    releaseSummary();
    await submission;

    expect(startedIn).toEqual(["session-a"]);
    expect(harness.requests.map((request) => request.question)).toEqual(["First question"]);
    expect(messages["session-b"]).toEqual([]);
  });
});

const spent = emptyBudgetState();
const overlongInstruction = "x".repeat(MAX_RESEARCH_TEXT_CHARS + 1);
const lengthRefusal = "The research plan instruction is too long; keep it under 4,000 characters.";

it.each([
  {
    scenario: "the spent budget exceeds the preset",
    budget: {
      ...spent,
      consumed: { ...spent.consumed, searches: presetLimits("conservative").searchesTotal + 1 },
    },
    instruction: "Change the scope",
    refusal: "The research has spent more than this depth allows; continue or cancel instead.",
  },
  {
    scenario: "a stored time closure leaves only the spent budget as the reason",
    budget: {
      ...spent,
      closed: { reason: "time" as const, dimension: null },
      consumed: { ...spent.consumed, searches: presetLimits("conservative").searchesTotal + 1 },
    },
    instruction: "Change the scope",
    refusal: "The research has spent more than this depth allows; continue or cancel instead.",
  },
  {
    scenario: "the instruction is too long with a fitting budget",
    budget: spent,
    instruction: overlongInstruction,
    refusal: lengthRefusal,
  },
  {
    scenario: "the instruction is too long without a budget",
    budget: null,
    instruction: overlongInstruction,
    refusal: lengthRefusal,
  },
])(
  "preserves history, context, and draft when $scenario",
  async ({ budget, instruction, refusal }) => {
    const research = { ...pendingResearch(researchPlan(undefined, "conservative")), budget };
    const section: ResearchSectionView = { status: "ready", active: research, history: [] };
    const messages: ChatDisplayMessage[] = Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: "Long history entry. ".repeat(80),
      createdAt: "2026-01-01T00:00:00.000Z",
    }));
    const summarize = vi.fn();
    const setMessages = vi.fn();
    const clearQuestionInput = vi.fn();
    const clearContextPaths = vi.fn();
    const setEditingMessageIndex = vi.fn();
    const saveCurrentChat = vi.fn();
    const updateChatModel = vi.fn(async () => {});
    let contextLimitTokens: number | undefined = 2000;
    let question = instruction;
    expect(shouldCompactForContext({ question, messages, contextLimitTokens })).toBe(true);
    const harness = createHarness({
      getMessages: () => messages,
      getQuestionInput: () => question,
      getResearchMode: () => "deep-research",
      getResearchState: () => section,
      getContextLimitTokens: () => contextLimitTokens,
      createResearchService: () =>
        ({
          summarizeChatHistoryForCompaction: summarize,
        }) as unknown as ResearchService,
      setMessages,
      clearQuestionInput,
      clearContextPaths,
      setEditingMessageIndex,
      saveCurrentChat,
      updateChatModel,
    });

    await harness.controller.submitQuestion();
    await harness.controller.submitEditedQuestion(0, instruction);
    await expect(
      harness.controller.submitResearchTurn(
        {
          type: "decision",
          decision: {
            researchId: research.researchId,
            decisionId: research.pending!.decisionId,
            expectedRevision: research.revision,
            payload: { action: "regenerate", preset: "conservative", instruction },
          },
        },
        "Replace plan",
      ),
    ).rejects.toThrow(refusal);

    expect(harness.statuses).toEqual([refusal, refusal]);
    expect(summarize).not.toHaveBeenCalled();
    expect(setMessages).not.toHaveBeenCalled();
    expect(saveCurrentChat).not.toHaveBeenCalled();
    expect(updateChatModel).not.toHaveBeenCalled();
    expect(clearQuestionInput).not.toHaveBeenCalled();
    expect(clearContextPaths).not.toHaveBeenCalled();
    expect(setEditingMessageIndex).not.toHaveBeenCalled();
    expect(harness.requests).toHaveLength(0);

    if (instruction === overlongInstruction) {
      contextLimitTokens = undefined;
      question = instruction.slice(0, MAX_RESEARCH_TEXT_CHARS);
      await harness.controller.submitQuestion();
      expect(harness.requests[0]?.question).toBe(question);
    }
  },
);
