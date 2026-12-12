import {
  emptyBudgetState,
  initialExecutions,
  initialPlanReview,
  planReportFixes,
  presetLimits,
  withPlanForReview,
  startResearchState,
  validateResearchSection,
  type ReportRemark,
  type ResearchBranch,
  type ResearchPlan,
  type ResearchPreset,
  type ResearchReport,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { ResearchService, type ResearchServiceOptions } from "@application/use-cases/research";
import type { ChatRunRequest } from "@application/use-cases/chat";
import type { NoteToolService } from "@application/research";
import { createResearchToolRegistry, runToolLoop } from "@adapters/research-tools";
import { ChatCompletionsRoundAdapter } from "@adapters/model-provider";
import { createResearchLabelCatalogue } from "@adapters/i18n";
import { emptyRetrieval, fixedNow, markdownSource } from "./factories";
import { FakeRetriever } from "./researchFakes";
import type {
  ChatModelProvider,
  ChatRequest,
  ChatResponseChunk,
  ModelRoundProvider,
  ModelRoundRequest,
  ModelRoundResult,
} from "@core/agent";
import type { ResearchNoteWriter, ResearchStatePort } from "@application/ports";
import type { ResearchSectionView } from "@core/research/deepResearch";
import type { ResearchAnswer } from "@core/answer";
import type { RetrievedChunk } from "@core/model";
import {
  bindAnswerToConversationRegistry,
  createConversationSourceRegistry,
  registerConversationEvidence,
  resolveConversationEvidence,
} from "@core/chat/sourceRegistry";

/** Builds an enabled required branch covering the first objective. */
export function researchBranch(index: number, patch: Partial<ResearchBranch> = {}): ResearchBranch {
  return {
    branchId: `branch-${index}`,
    title: `Branch ${index}`,
    task: `Investigate aspect ${index}`,
    expectedOutput: "Findings",
    priority: "required",
    enabled: true,
    objectives: ["Objective"],
    sourceScope: "indexOnly",
    dependsOn: [],
    ...patch,
  };
}

/** Builds a valid plan with the given branches and the preset limits row. */
export function researchPlan(
  branches: readonly ResearchBranch[] = [researchBranch(1), researchBranch(2)],
  preset: ResearchPreset = "thorough",
  patch: Partial<ResearchPlan> = {},
): ResearchPlan {
  return {
    planId: "plan-1",
    revision: 1,
    objectives: ["Objective"],
    reportOutline: ["Summary"],
    branches,
    knownOmissions: [],
    preset,
    limits: presetLimits(preset),
    generationsUsed: 1,
    approvedAt: null,
    ...patch,
  };
}

/** Builds a research awaiting approval of the given plan. */
export function pendingResearch(plan: ResearchPlan = researchPlan()): ResearchState {
  return withPlanForReview(
    startResearchState("research-1", "Question", "2026-01-01T00:00:00.000Z"),
    plan,
    "decision-1",
    "2026-01-01T00:00:00.000Z",
  );
}

/** Returns the model reply of a valid plan as the plan generator expects it; the second branch still asks for a dependency, which the parser ignores. */
export function planReply(branchCount: 2 | 3 = 2): string {
  const branches = [
    { title: "Background", task: "Collect background", expectedOutput: "Notes", objectives: [1] },
    { title: "Details", task: "Collect details", expectedOutput: "Notes", dependsOn: [1] },
    { title: "Context", task: "Collect context", expectedOutput: "Notes" },
  ];
  return JSON.stringify({
    objectives: ["Understand the topic"],
    reportOutline: ["Overview"],
    knownOmissions: [],
    branches: branches.slice(0, branchCount),
  });
}

/** Builds a research service with tool calling and an index whose model answers with the given replies. */
export function deepResearchService(
  model: ChatModelProvider,
  overrides: Partial<ResearchServiceOptions> = {},
): ResearchService {
  return new ResearchService({
    toolsetFactory: createResearchToolRegistry,
    runToolLoop,
    modelRoundFactory: (chatModel) => new ChatCompletionsRoundAdapter(chatModel),
    retriever: new FakeRetriever(emptyRetrieval()),
    chatModel: model,
    chatModelName: "model",
    toolCapabilities: {
      calls: true,
      choiceRequired: true,
      choiceSpecific: true,
      parallelCalls: false,
    },
    now: fixedNow,
    researchLabels: createResearchLabelCatalogue(),
    ...overrides,
  });
}

/** Builds a chat run request for one research turn. */
export function researchTurn(question: string, research?: ResearchTurnInput): ChatRunRequest {
  return {
    question,
    chatHistory: [],
    appendQuestion: true,
    contextPaths: [],
    includeActiveFile: false,
    includeContextDiagnostics: false,
    modelLabel: "model",
    ...(research ? { research } : {}),
  };
}

/** A model whose first call waits until its request is aborted and whose later calls reply with a plan. */
export class StallingPlanModel implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    this.requests.push(request);
    if (this.requests.length === 1) {
      await new Promise<never>((_, reject) => {
        request.signal?.addEventListener("abort", () =>
          reject(new DOMException("Stopped", "AbortError")),
        );
      });
    }
    yield { content: planReply(), isComplete: true };
  }
}

/** An in-memory research state port that applies every commit without revision checks. */
export class MemoryResearchState implements ResearchStatePort {
  readonly commits: ResearchState[] = [];
  readonly expectedRevisions: (number | null)[] = [];

  read(): ResearchSectionView {
    const active = this.commits.at(-1) ?? null;
    return { status: "ready", active, history: [] };
  }

  async commit(next: ResearchState, expectedRevision?: number | null): Promise<void> {
    this.commits.push(next);
    this.expectedRevisions.push(expectedRevision ?? null);
  }
}

/**
 * Model rounds of branch attempts: a first round searches the index for the branch task and the
 * next one answers with a finding citing the evidence id from the tool result. A task listed in
 * `hang` waits until its request is aborted or `releaseHangs` is called, after calling `onHang`.
 * The rounds started and the peak number of rounds in flight at once are recorded.
 */
export class BranchModelRounds implements ModelRoundProvider {
  readonly tasks: string[] = [];
  tool: "search_index" | "read_note" = "search_index";
  readonly hang = new Set<string>();
  onHang: () => void = () => undefined;
  closing: (task: string, evidenceId: string) => string = () => "";
  peakConcurrentRounds = 0;
  startedRounds = 0;
  private activeRounds = 0;
  private releases: (() => void)[] = [];

  releaseHangs(): void {
    for (const release of this.releases.splice(0)) release();
  }

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async runRound(request: ModelRoundRequest): Promise<ModelRoundResult> {
    this.activeRounds += 1;
    this.startedRounds += 1;
    this.peakConcurrentRounds = Math.max(this.peakConcurrentRounds, this.activeRounds);
    try {
      await Promise.resolve();
      return await this.reply(request);
    } finally {
      this.activeRounds -= 1;
    }
  }

  private async reply(request: ModelRoundRequest): Promise<ModelRoundResult> {
    const last = request.messages.at(-1);
    if (last?.role === "tool") {
      const id = /"evidenceId"\s*:\s*"([^"]+)"/u.exec(String(last.content))?.[1] ?? "missing";
      const task = String(request.messages.find((message) => message.role === "user")?.content);
      const text = `The moon pulls the oceans and causes tides [${id}].${this.closing(task, id)}`;
      return {
        items: [{ type: "text", text }],
        stopReason: "complete",
      };
    }
    const task = String(
      request.messages.filter((message) => message.role === "user").at(-1)?.content,
    );
    this.tasks.push(task);
    if ([...this.hang].some((entry) => task.includes(entry))) {
      await new Promise<void>((resolve, reject) => {
        request.signal?.addEventListener("abort", () =>
          reject(new DOMException("Stopped", "AbortError")),
        );
        this.releases.push(resolve);
        this.onHang();
      });
    }
    return {
      items: [
        {
          type: "toolCall",
          call: {
            id: `call-${this.tasks.length}`,
            name: this.tool,
            arguments:
              this.tool === "read_note"
                ? { path: "Notes/tides.md" }
                : { query: task.slice(0, 200) },
          },
        },
      ],
      stopReason: "tool_calls",
    };
  }
}

export const NO_REMARKS = JSON.stringify({ remarks: [] });

export type ScriptedReply = string | { cut: string } | (() => string);

function isReportReview(request: ChatRequest): boolean {
  return String(request.messages[0]?.content).startsWith("You review a research report.");
}

function isReportRevision(request: ChatRequest): boolean {
  return String(request.messages[0]?.content).includes(
    "Rewrite only the sections that have remarks",
  );
}

function isReportReconcile(request: ChatRequest): boolean {
  return String(request.messages[0]?.content).includes(
    "still states a figure the revised sections no longer state",
  );
}

/** Turns a scripted reply into the one chunk of a model call; a `cut` one stops at the output limit. */
function scriptedChunk(reply: ScriptedReply): ChatResponseChunk {
  const cut = typeof reply === "object";
  const content = typeof reply === "function" ? reply() : cut ? reply.cut : reply;
  return {
    content,
    isComplete: true,
    events: [
      { type: "usage", inputTokens: 5, outputTokens: 1, reasoningTokens: 0, cachedInputTokens: 0 },
      ...(cut ? [{ type: "complete" as const, stopReason: "length" as const }] : []),
    ],
  };
}

/** Builds the reviewer reply holding one rewrite remark per given section and problem. */
export function remarksReply(...remarks: [section: number, problem: string][]): string {
  return JSON.stringify({
    remarks: remarks.map(([section, problem]) => ({ section, problem, needs: "rewrite" })),
  });
}

/** Builds a stored rewrite remark. */
export function reportRemark(id: number, section: number, problem: string): ReportRemark {
  return {
    remarkId: `remark-${id}`,
    section,
    quote: null,
    problem,
    needs: "rewrite",
    title: "",
    task: "",
  };
}

/** Builds an approved research of one branch whose collected finding waits to be written up. */
export function collectedResearch(
  preset: ResearchPreset = "balanced",
  finding = "The moon causes tides. The readings were 12.5 and 15.",
): ResearchState {
  const state = gatheringResearch(researchPlan([researchBranch(1)], preset));
  return {
    ...state,
    phase: "synthesizing",
    plan: { ...state.plan!, approvedAt: "2026-05-15T00:00:00.000Z" },
    executions: state.executions.map((execution) => ({
      ...execution,
      state: "completed",
      attempts: 1,
      finding: { text: finding, citationTokens: [], partial: false },
    })),
    budget: {
      ...emptyBudgetState(),
      consumed: { branchAttempts: 1, modelRounds: 5, searches: 2, evidenceItems: 0 },
      attemptsByBranch: { "branch-1": 1 },
    },
  };
}

/**
 * Builds a research paused on the fixes its first review proposes, `branch-fix-1` and
 * `branch-fix-2`, in a round that also holds one remark for the text.
 */
export function proposingResearch(): ResearchState {
  const collected = collectedResearch();
  const remarks: ReportRemark[] = [
    {
      ...reportRemark(1, 1, "No source for the sun."),
      quote: "The sun adds to it.",
      needs: "research",
      title: "Check the sun",
      task: "Find the pull of the sun.",
    },
    {
      ...reportRemark(2, 1, "No date."),
      needs: "research",
      title: "Check the date",
      task: "Find the date.",
    },
    reportRemark(3, 1, "The ending is unclear."),
  ];
  const draft = "## Tides\n\nThe moon causes tides. The sun adds to it.\n";
  let ids = 0;
  const proposal = planReportFixes(
    collected.plan!,
    collected.executions,
    remarks,
    [draft],
    (prefix) => `${prefix}-fix-${++ids}`,
  );
  return {
    ...collected,
    phase: "reviewing",
    pending: {
      decisionId: "decision-f",
      kind: "report-review",
      artifactRevision: collected.plan!.revision,
    },
    reportReview: {
      draft,
      concise: false,
      cut: false,
      rounds: [{ remarks, revised: false, proposal }],
      done: false,
    },
  };
}

/** Returns a port holding the research as it reads back from storage, failing when it does not. */
export function storedResearch(state: ResearchState): MemoryResearchState {
  const read = validateResearchSection(
    JSON.parse(JSON.stringify({ schema: 1, active: state, history: [] })),
  );
  if (!read.ok) throw new Error(read.message);
  const port = new MemoryResearchState();
  port.commits.push(read.value.active!);
  return port;
}

/**
 * Answers the clarification and verification calls of a research the way a cooperative model
 * would: the question is ready, every finding yields one claim with its first citation serving the
 * first objective, and each claim with a passage is supported by a quote copied from it. A report
 * review finds nothing to fix. Returns null for any other call.
 */
function cooperativeResearchReply(request: ChatRequest): string | null {
  const system = String(request.messages[0]?.content);
  const user = String(request.messages.at(-1)?.content);
  if (isReportReview(request)) return NO_REMARKS;
  if (system.startsWith("You decide whether")) {
    return JSON.stringify({ status: "ready", assumptions: ["Plain reading"] });
  }
  if (system.startsWith("You extract")) {
    const claims = [...user.matchAll(/<finding id="(\d+)">\n([\s\S]*?)\n<\/finding>/gu)].map(
      (match) => ({
        finding: Number(match[1]),
        text: match[2]!.replace(/\s*\[[^\]]+\]/gu, "").trim(),
        tokens: [...match[2]!.matchAll(/\[([^\]\s]+)\]/gu)].map((token) => token[1]),
        objective: 1,
      }),
    );
    return JSON.stringify({ claims });
  }
  if (system.startsWith("You check claims")) {
    const assessments = [...user.matchAll(/<claim id="(\d+)">([\s\S]*?)<\/claim>/gu)].map(
      (match) => {
        const passage = /<passage token="[^"]+">\n([\s\S]*?)\n<\/passage>/u.exec(match[2]!)?.[1];
        return passage
          ? {
              claim: Number(match[1]),
              verdict: "supported",
              quote: passage.slice(0, 20),
              contradicting: [],
            }
          : { claim: Number(match[1]), verdict: "unsupported", quote: null, contradicting: [] };
      },
    );
    return JSON.stringify({ assessments });
  }
  return null;
}

export const CUT_PROBE_MODEL = "cut-probe";

/**
 * A chat model that answers clarification and verification cooperatively, drafts a three-branch
 * plan and writes `reportBody` or a summary, after streamed reasoning, citing the first verified
 * claim token and one token no claim holds; with `cutReport` the output limit stops it. Report
 * reviews and revisions are kept apart and answered from their queues.
 */
export class PlanAndReportModel implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];
  readonly reviews: ChatRequest[] = [];
  readonly revisions: ChatRequest[] = [];
  readonly reconciles: ChatRequest[] = [];
  reviewReplies: ScriptedReply[] = [];
  revisionReplies: ScriptedReply[] = [];
  reconcileReplies: ScriptedReply[] = [];
  reportBody: string | null = null;
  onReport: () => void | Promise<void> = () => undefined;
  cutReport = false;
  reportSuffix = "";
  plan = planReply(3);

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    if (request.model === CUT_PROBE_MODEL) {
      yield { content: "", isComplete: true, events: [{ type: "complete", stopReason: "length" }] };
      return;
    }
    if (isReportReview(request)) {
      this.reviews.push(request);
      const reply = this.reviewReplies.shift();
      yield reply === undefined ? { content: NO_REMARKS, isComplete: true } : scriptedChunk(reply);
      return;
    }
    if (isReportRevision(request)) {
      this.revisions.push(request);
      yield scriptedChunk(this.revisionReplies.shift() ?? "");
      return;
    }
    if (isReportReconcile(request)) {
      this.reconciles.push(request);
      yield scriptedChunk(this.reconcileReplies.shift() ?? "");
      return;
    }
    this.requests.push(request);
    const routed = cooperativeResearchReply(request);
    if (routed !== null) {
      yield { content: routed, isComplete: true };
      return;
    }
    if (String(request.messages[0]?.content).startsWith("You plan")) {
      yield { content: this.plan, isComplete: true };
      return;
    }
    await this.onReport();
    const claims = String(request.messages.at(-1)?.content);
    const token = /\[([^\]\s]+)\]/u.exec(claims.slice(claims.indexOf("Findings:")))?.[1];
    for (const text of ["Weigh the mo", "on pull"]) {
      yield {
        content: "",
        isComplete: false,
        events: [{ type: "reasoning-delta", segmentId: "reasoning-0", text }],
      };
    }
    if (this.cutReport) {
      yield {
        content: this.reportBody ?? "",
        isComplete: true,
        events: [{ type: "complete", stopReason: "length" }],
      };
      return;
    }
    yield {
      content:
        this.reportBody ??
        `# Report\n\nThe moon pulls the oceans and causes tides [${token}]. Waves exist [source-9:revision-9].${this.reportSuffix}`,
      isComplete: true,
      events: [
        {
          type: "usage",
          inputTokens: 40,
          outputTokens: 9,
          reasoningTokens: 0,
          cachedInputTokens: 0,
        },
      ],
    };
  }
}

/** A conversation source registry with the answer registration and evidence lookup of a chat turn. */
export class ResearchRegistry {
  registry = createConversationSourceRegistry();

  readonly finalizeAnswer = (answer: ResearchAnswer): ResearchAnswer => {
    const registered = registerConversationEvidence(
      this.registry,
      answer.evidence ?? [],
      answer.createdAt,
    );
    this.registry = registered.registry;
    return bindAnswerToConversationRegistry(
      answer,
      registered.registry,
      registered.revisionIdByEvidenceId,
    );
  };

  readonly resolveEvidence = (revisionIds: readonly string[]): RetrievedChunk[] =>
    resolveConversationEvidence(this.registry, revisionIds);
}

/** Builds an approved research paused in gathering, optionally waiting on a stale-plan decision. */
export function pausedResearch(
  staleDecision = false,
  plan: Partial<ResearchPlan> = {},
): ResearchState {
  const pending = pendingResearch(
    researchPlan(undefined, "balanced", { approvedAt: "2026-01-01T00:00:00.000Z", ...plan }),
  );
  return {
    ...pending,
    phase: "gathering",
    pending: staleDecision
      ? {
          decisionId: "decision-stale",
          kind: "stale-plan",
          artifactRevision: pending.plan!.revision,
        }
      : null,
    executions: initialExecutions(pending.plan!),
    budget: {
      ...emptyBudgetState(),
      consumed: { branchAttempts: 1, modelRounds: 5, searches: 2, evidenceItems: 1 },
      attemptsByBranch: { "branch-1": 1 },
    },
  };
}

/** Builds an approved research of the given plan that is gathering and has spent nothing yet. */
export function gatheringResearch(plan: ResearchPlan): ResearchState {
  const approved = { ...plan, approvedAt: "2026-01-01T00:00:00.000Z" };
  return {
    ...pendingResearch(approved),
    phase: "gathering",
    pending: null,
    executions: initialExecutions(approved),
  };
}

/** A report model that verifies cooperatively and cites every bracketed token of the claims it receives, in order. */
export class CitingReportModel implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    this.requests.push(request);
    const routed = cooperativeResearchReply(request);
    if (routed !== null) {
      yield { content: routed, isComplete: true };
      return;
    }
    const findings = String(request.messages.at(-1)?.content);
    const tokens = [...findings.matchAll(/\[([^\]\s]+)\]/gu)].map((match) => match[1]);
    yield {
      content: `# Report\n\n${tokens.map((token) => `Fact [${token}].`).join(" ")}`,
      isComplete: true,
    };
  }
}

/**
 * In-memory research note writer. A path listed in `raced` gets a file just before its create, as
 * if another writer won the race, `failures` makes the next creates throw, and `hold` pauses them.
 */
export class MemoryResearchNotes implements ResearchNoteWriter {
  readonly files = new Map<string, string>();
  readonly folders: string[] = [];
  raced = new Set<string>();
  failures = 0;
  creates = 0;
  private gate: Promise<void> | null = null;

  /** Holds every create until the returned release is called. */
  hold(): () => void {
    let release = () => {};
    this.gate = new Promise((resolve) => (release = resolve));
    return () => {
      this.gate = null;
      release();
    };
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async ensureFolder(path: string): Promise<void> {
    this.folders.push(path);
  }

  async createNew(path: string, content: string): Promise<boolean> {
    this.creates += 1;
    if (this.gate) await this.gate;
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("Disk is full.");
    }
    if (this.raced.delete(path)) this.files.set(path, "other writer");
    if (this.files.has(path)) return false;
    this.files.set(path, content);
    return true;
  }
}

/** Builds a finished research report with the given markdown. */
export function finishedReport(markdown: string): ResearchReport {
  return {
    reportId: "report-1",
    quality: "partial",
    markdown,
    completedBranches: ["branch-1"],
    missingBranches: [],
    stopReason: "All branches settled.",
    createdAt: "2026-03-04T05:06:07.000Z",
    verification: null,
  };
}

/** A note service whose read_note returns one registered chunk of the tides note. */
export function tidesNoteTools(): NoteToolService {
  return {
    setCitationProvider: () => undefined,
    definitions: () => [],
    mutationEnabled: () => false,
    execute: async () => ({
      ok: true,
      result: JSON.stringify({
        ok: true,
        evidenceId: "note:tides",
        chunks: [
          {
            id: "note:tides",
            evidenceSource: { ...markdownSource("Notes/tides.md"), id: "note:tides" },
            text: "The moon causes tides.",
          },
        ],
      }),
    }),
  };
}

export const REVIEW_QUOTE = "The moon causes tides.";

/** Builds one added step of a plan review reply, resting on a quoted claim of the evidence branch. */
export function reviewStep(evidence: string, quote = REVIEW_QUOTE, patch: object = {}) {
  return {
    title: "Check the sun",
    task: "Compare the solar tide",
    reason: "The sun is missing",
    evidence: { branch: evidence, quote },
    objectives: [1],
    ...patch,
  };
}

/** Returns the model reply of a plan review that adds the given steps. */
export function reviewReply(...add: object[]): string {
  return JSON.stringify({ add, cancel: [] });
}

/**
 * Answers plan reviews from a scripted queue, an empty object once it runs out, after calling
 * `onReview`; every other call goes to the given research model.
 */
export class ReviewModel implements ChatModelProvider {
  readonly reviews: ChatRequest[] = [];

  constructor(
    private readonly replies: string[] = [],
    private readonly onReview: () => void = () => undefined,
    private readonly research: ChatModelProvider = new CitingReportModel(),
  ) {}

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    if (!String(request.messages[0]!.content).startsWith("You review the plan")) {
      yield* this.research.streamChat(request);
      return;
    }
    this.reviews.push(request);
    this.onReview();
    yield { content: this.replies.shift() ?? "{}", isComplete: true };
  }
}

/** Builds an approved research of the given branches that is gathering with an unused plan review. */
export function reviewableResearch(
  branches: readonly ResearchBranch[],
  preset: ResearchPreset = "balanced",
): ResearchState {
  return {
    ...gatheringResearch(researchPlan(branches, preset)),
    review: initialPlanReview(),
  };
}
