import { INDEX_ADD_TOOL, type ApiFormat, type ToolCallingCapabilities } from "@core/agent";
import type { ResearchAnswer } from "@core/answer";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { isMcpToolName } from "@core/mcp";
import type { ResearchStreamEvent } from "@application/contracts/research";
import type { ResearchStatePort } from "@application/ports/researchState";
import type {
  ContextDiagnostics,
  DeepResearchChildRunDiagnostic,
  DeepResearchTurnKind,
  ReviewCallDiagnostic,
  ToolCallDiagnostic,
} from "@core/diagnostics";
import {
  boundDiagnosticId,
  boundDiagnosticText,
  deepResearchTurnDiagnostics,
  type BranchAllocation,
  type BranchFinding,
  type ResearchReportReview,
  type ResearchState,
  type ResearchWork,
} from "@core/research/deepResearch";
import { deepResearchAnswerDiagnostics } from "./answerStats";
import { createEmptyContextDiagnostics } from "../strategies/ResearchDiagnostics";
import type { ResearchExecutionContext } from "../strategies/ResearchStrategy";
import type { BranchRunner } from "./branchRunner";

const MAX_TOOL_CALLS = 100;

export interface DeepResearchTurnModel {
  name: string;
  apiFormat?: ApiFormat;
  toolCapabilities: ToolCallingCapabilities;
}
const recorders = new WeakMap<ResearchExecutionContext, DeepResearchTurnRecorder>();

/** Returns the recorder of a turn context, present only when the request asked for diagnostics. */
export function turnRecorderOf(ctx: ResearchExecutionContext): DeepResearchTurnRecorder | null {
  return recorders.get(ctx) ?? null;
}

/**
 * Collects the diagnostics of one Deep Research turn through narrow observation points: committed
 * states, branch attempts and main-path tool events. It never stores finding text; the one prompt it keeps is the initial
 * plan request.
 */
export class DeepResearchTurnRecorder {
  private readonly before: ResearchState | null;
  private after: ResearchState | null = null;
  private readonly runs = new Map<string, DeepResearchChildRunDiagnostic[]>();
  private readonly tools = new Map<string, ToolCallDiagnostic>();
  private omittedTools = 0;
  private turnKind: DeepResearchTurnKind = "start";
  private prompt: RunPromptSnapshot | null = null;
  private review: ResearchReportReview | null = null;
  private readonly reviewCalls: ReviewCallDiagnostic[] = [];

  constructor(
    readonly ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    private readonly model: DeepResearchTurnModel,
    private readonly now: () => Date,
  ) {
    const view = port.read();
    this.before = view.status === "ready" ? view.active : null;
    recorders.set(ctx, this);
  }

  setTurnKind(kind: DeepResearchTurnKind): void {
    this.turnKind = kind;
  }

  recordPrompt(prompt: RunPromptSnapshot): void {
    this.prompt = prompt;
  }

  observeReview(call: ReviewCallDiagnostic): void {
    this.reviewCalls.push(call);
  }

  /** Wraps the research state port so every committed state becomes the turn's latest state and its report review the last one seen. */
  observePort(port: ResearchStatePort): ResearchStatePort {
    return {
      read: () => port.read(),
      commit: async (state, expectedRevision) => {
        const result = await port.commit(state, expectedRevision);
        this.after = state;
        if (state.reportReview) this.review = state.reportReview;
        return result;
      },
    };
  }

  /** Wraps a branch runner so each attempt records its measured usage and failure. */
  observeRunner<T extends BranchRunner>(runner: T): BranchRunner {
    const record = (
      work: ResearchWork,
      allocation: BranchAllocation,
      startedAt: Date,
      outcome: { finding: BranchFinding } | { error: unknown },
    ): void => {
      const usage = runner.usage?.(work.workId) ?? null;
      const child = runner.childRun?.(work.workId) ?? null;
      const ref = runner.runRef?.(work.workId) ?? null;
      const entry: DeepResearchChildRunDiagnostic = {
        attempt: allocation.attempt,
        path: runner.path,
        rounds: usage?.modelRounds ?? null,
        searches: usage?.searches ?? null,
        evidenceItems: usage?.evidenceItems ?? null,
        ...(usage?.toolCounts ? { tools: { ...usage.toolCounts } } : {}),
        ...(usage?.fetches === undefined ? {} : { fetches: usage.fetches }),
        ...(usage?.sources === undefined ? {} : { sources: usage.sources }),
        allocatedRounds: allocation.modelRounds,
        allocatedSearches: allocation.searches,
        startedAt: startedAt.toISOString(),
        endedAt: this.now().toISOString(),
        ...(ref
          ? { sessionId: boundDiagnosticId(ref.sessionId), runId: boundDiagnosticId(ref.runId) }
          : {}),
        ...(child
          ? { childOutcome: boundDiagnosticText(child.outcome), childEvidence: child.evidenceCount }
          : {}),
        ...("finding" in outcome
          ? claimCounts(work, outcome.finding)
          : { error: errorText(outcome.error) }),
      };
      this.runs.set(work.workId, [...(this.runs.get(work.workId) ?? []), entry]);
    };
    return {
      path: runner.path,
      run: async (work, allocation, signal) => {
        const startedAt = this.now();
        try {
          const finding = await runner.run(work, allocation, signal);
          record(work, allocation, startedAt, { finding });
          return finding;
        } catch (error) {
          record(work, allocation, startedAt, { error });
          throw error;
        }
      },
      ...(runner.usage ? { usage: (workId: string) => runner.usage!(workId) } : {}),
      ...(runner.runRef ? { runRef: (workId: string) => runner.runRef!(workId) } : {}),
      ...(runner.childRun ? { childRun: (workId: string) => runner.childRun!(workId) } : {}),
    };
  }

  /** Records main-path tool calls of the turn; child tool calls carry a parent and are skipped. */
  observeEvent(event: ResearchStreamEvent): void {
    if (event.type === "tool-call-start" && event.parentId === undefined) {
      if (this.tools.size >= MAX_TOOL_CALLS) {
        this.omittedTools += 1;
        return;
      }
      this.tools.set(event.id, {
        id: boundDiagnosticText(event.id),
        name: boundDiagnosticText(event.name),
        status: "skipped",
        arguments: {},
        round: event.round,
      });
    }
    if (event.type === "tool-call-end") {
      const call = this.tools.get(event.id);
      if (call) {
        call.status = event.ok ? "success" : "failed";
        if (event.resultSummary && !isMcpToolName(call.name) && call.name !== INDEX_ADD_TOOL) {
          call.resultPreview = boundDiagnosticText(event.resultSummary);
        }
      }
    }
  }

  /** Returns the turn's diagnostics; the answer text is measured only when this turn holds a finished report. */
  diagnostics(answer?: ResearchAnswer): ContextDiagnostics {
    const diagnostics = createEmptyContextDiagnostics(
      this.ctx.request.contextMode ?? "include",
      "deep-research",
    );
    diagnostics.question = (this.after ?? this.before)?.question ?? this.ctx.question;
    diagnostics.modelName = this.model.name;
    if (this.model.apiFormat) diagnostics.modelApiFormat = this.model.apiFormat;
    diagnostics.toolCapabilities = this.model.toolCapabilities;
    diagnostics.searchMode = this.ctx.searchMode;
    diagnostics.tools = [...this.tools.values()];
    if (this.prompt) diagnostics.prompt = this.prompt;
    if (this.omittedTools > 0) {
      diagnostics.warnings.push(`${this.omittedTools} main-path tool call(s) omitted.`);
    }
    diagnostics.deepResearch = deepResearchTurnDiagnostics({
      turnKind: this.turnKind,
      before: this.before,
      after: this.after,
      runs: this.runs,
      review: this.review,
      reviewCalls: this.reviewCalls,
    });
    const report = (this.after ?? this.before)?.report;
    if (answer && report) {
      diagnostics.answer = deepResearchAnswerDiagnostics(answer, report.verification !== null);
    }
    if (this.ctx.request.mcp) diagnostics.mcp = this.ctx.request.mcp.diagnostics();
    return diagnostics;
  }
}

/** Counts the claims and quoted claims of a gather finding; other works are not asked for claims. */
function claimCounts(
  work: ResearchWork,
  finding: BranchFinding,
): Pick<DeepResearchChildRunDiagnostic, "claims" | "quotedClaims"> {
  if (work.kind !== "gather") return {};
  const claims = finding.claims ?? [];
  return { claims: claims.length, quotedClaims: claims.filter((claim) => claim.quote).length };
}

function errorText(error: unknown): string {
  return boundDiagnosticText(error instanceof Error ? error.message : String(error));
}

/**
 * Forwards the events of a turn to the recorder and attaches the turn's diagnostics to its
 * completed answer, so the assistant message carries them like a Thinking answer does. A turn that
 * fails first emits its diagnostics as a context event, so its report can still be opened.
 */
export async function* withTurnDiagnostics<R>(
  events: AsyncGenerator<ResearchStreamEvent, R>,
  recorder: DeepResearchTurnRecorder,
): AsyncGenerator<ResearchStreamEvent, R> {
  for (;;) {
    let next: IteratorResult<ResearchStreamEvent, R>;
    try {
      next = await events.next();
    } catch (error) {
      yield { type: "context", diagnostics: recorder.diagnostics() };
      throw error;
    }
    if (next.done) return next.value;
    const event = next.value;
    recorder.observeEvent(event);
    yield event.type === "complete"
      ? {
          ...event,
          answer: { ...event.answer, contextDiagnostics: recorder.diagnostics(event.answer) },
        }
      : event;
  }
}
