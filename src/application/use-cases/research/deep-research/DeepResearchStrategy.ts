import type {
  ApiFormat,
  ChatModelProvider,
  ChatRequest,
  PageToolSet,
  ToolCallingCapabilities,
} from "@core/agent";
import type { ImageSearchRegistry, McpTurnToolset } from "@application/ports";
import type { ResearchStatePort } from "@application/ports/researchState";
import type { ResearchLabelsPort } from "@application/ports/researchLabels";
import type { SubAgentExecutionPort } from "@application/ports/subAgent";
import type { ResearchModeWebParameters } from "@core/research";
import type { SubAgentPort } from "@application/research/subAgentPort";
import type { SubAgentToolSources } from "../sub-agent/subAgentToolContext";
import {
  STORED_GENERATIONS_CAP,
  applyDecision,
  canReportFromCollected,
  parseStalePlanPayload,
  decisionMismatch,
  deepResearchRejected,
  endResearch,
  label,
  researchLanguageOf,
  isPlanStale,
  parsePlanDecisionPayload,
  withPlanForReview,
  type ResearchDecision,
  type ResearchLabels,
  type ResearchPreset,
  type ResearchSourceScope,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchExecutionContext, ResearchStrategy } from "../strategies/ResearchStrategy";
import { ResearchPlanService } from "./ResearchPlanService";
import { ResearchClarificationService } from "./ResearchClarificationService";
import { clarificationTurn, startTurn, type PlanningTurnContext } from "./researchPlanningTurn";
import { finish, runApprovedTurn, type TurnEvents } from "./deepResearchRun";
import { rewriteReportTurn } from "./researchReportRewrite";
import { planReviewTurn } from "./planReviewTurn";
import { reportReviewTurn } from "./reportReviewTurn";
import { isAbort, isExecuting, reopenedBudget, stale } from "./strategyHelpers";
import {
  abandonsPlanning,
  checkReplanBudget,
  checkTurnText,
  preflightScope,
  readActiveResearch,
  resolveResearchTurn,
  type ResearchSources,
} from "./deepResearchTurns";
import {
  DeepResearchTurnRecorder,
  turnRecorderOf,
  withTurnDiagnostics,
} from "./DeepResearchTurnRecorder";

export interface DeepResearchStrategyDeps {
  chatModel: ChatModelProvider;
  chatModelName: string;
  apiFormat?: ApiFormat;
  chatOptions: Pick<ChatRequest, "temperature" | "maxTokens">;
  toolCapabilities: ToolCallingCapabilities;
  hasIndex: boolean;
  hasWeb: boolean;
  imageSearch?: ImageSearchRegistry;
  now: () => Date;
  createId?(): string;
  createBranchEngine(): SubAgentPort;
  branchSources: SubAgentToolSources;
  branchExecution(
    web: ResearchModeWebParameters,
    pageToolSet: PageToolSet,
    mcp?: McpTurnToolset,
  ): SubAgentExecutionPort;
  setTimer?: (delayMs: number, callback: () => void) => () => void;
  researchLabels: ResearchLabelsPort;
  onStage?(stage: string): void;
}

/**
 * Runs one turn of a Deep Research that spans several ordinary chat turns: start a research and
 * put its plan up for review, apply a plan decision, write a paused research up, or cancel. Every state change is committed
 * through the research state port with the expected revision before the turn completes.
 */
export class DeepResearchStrategy implements ResearchStrategy {
  constructor(private readonly deps: DeepResearchStrategyDeps) {}

  async *execute(ctx: ResearchExecutionContext): TurnEvents {
    const port = ctx.request.researchState;
    if (!port || ctx.request.includeContextDiagnostics !== true) return yield* this.turn(ctx);
    const observed: ResearchExecutionContext = { ...ctx };
    const recorder = new DeepResearchTurnRecorder(
      observed,
      port,
      {
        name: this.deps.chatModelName,
        ...(this.deps.apiFormat ? { apiFormat: this.deps.apiFormat } : {}),
        toolCapabilities: this.deps.toolCapabilities,
      },
      () => this.deps.now(),
    );
    observed.request = { ...ctx.request, researchState: recorder.observePort(port) };
    return yield* withTurnDiagnostics(this.turn(observed), recorder);
  }

  private async *turn(ctx: ResearchExecutionContext): TurnEvents {
    const port = ctx.request.researchState;
    if (!port) {
      throw deepResearchRejected("research-state-unreadable", "Deep Research needs a saved chat.");
    }
    let active = readActiveResearch(port.read());
    if (active && abandonsPlanning(ctx.request.research, active)) {
      const reason = this.labels(active).interruptedPlanning;
      await port.commit(endResearch(active, "failed", reason, this.now()), active.revision);
      active = null;
    }
    const turn = resolveResearchTurn(ctx.request.research, active, ctx.question);
    checkTurnText(turn, ctx.question);
    turnRecorderOf(ctx)?.setTurnKind(turn.type);
    if (turn.type === "start") return yield* this.start(ctx, port);
    if (turn.type === "decision") {
      if (!active) throw stale();
      return yield* this.decide(ctx, port, active, turn.decision);
    }
    if (turn.type === "report") return yield* this.reportNow(ctx, port, active, turn.researchId);
    if (turn.type === "rewrite")
      return yield* rewriteReportTurn(this.deps, ctx, port, active, turn);
    if (!active || active.researchId !== turn.researchId) throw stale();
    if (turn.type === "continue") return yield* this.resume(ctx, port, active);
    const labels = this.labels(active);
    const cancelled = endResearch(active, "cancelled", labels.cancelledByUser, this.now());
    await port.commit(cancelled, active.revision);
    return yield* finish(ctx, cancelled, labels.turnCancelled);
  }

  private start(ctx: ResearchExecutionContext, port: ResearchStatePort): TurnEvents {
    const scope = preflightScope(ctx.searchMode, this.sources());
    return startTurn(this.planningTurn(ctx, port, scope));
  }

  private planningTurn(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    scope: ResearchSourceScope,
  ): PlanningTurnContext {
    return {
      ctx,
      port,
      now: () => this.now(),
      createId: (prefix) => this.createId(prefix),
      labels: (state) => this.labels(state),
      planService: (planning, used, preset) => this.planService(ctx, scope, planning, used, preset),
      clarification: () =>
        new ResearchClarificationService({
          chatModel: this.deps.chatModel,
          model: this.deps.chatModelName,
          chatOptions: this.deps.chatOptions,
          ...(ctx.request.chatHistory ? { chatHistory: ctx.request.chatHistory } : {}),
          ...(ctx.request.signal ? { signal: ctx.request.signal } : {}),
        }),
    };
  }

  private async *decide(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    active: ResearchState,
    decision: ResearchDecision,
  ): TurnEvents {
    if (decisionMismatch(active, decision)) throw stale();
    if (active.pending?.kind === "stale-plan") {
      return yield* this.decideStale(ctx, port, active, decision);
    }
    const kind = active.pending?.kind;
    if (kind === "plan-review" || kind === "report-review") {
      const reviewTurn = kind === "plan-review" ? planReviewTurn : reportReviewTurn;
      return yield* reviewTurn(this.deps, ctx, port, active, decision, (prefix) =>
        this.createId(prefix),
      );
    }
    if (active.pending?.kind === "observation") {
      const writing: ResearchState = {
        ...active,
        phase: "synthesizing",
        pending: null,
        revision: active.revision + 1,
        updatedAt: this.now(),
      };
      await port.commit(writing, active.revision);
      return yield* this.run(ctx, port, writing);
    }
    if (active.pending?.kind === "clarification") {
      const scope = preflightScope(ctx.searchMode, this.sources());
      return yield* clarificationTurn(this.planningTurn(ctx, port, scope), active, decision);
    }
    const context = { now: this.now(), nextDecisionId: this.createId("decision") };
    const consumed = applyDecision(active, decision, { ...context, regenerated: null });
    if (!consumed.ok) throw deepResearchRejected(consumed.code, consumed.message);
    const payload = parsePlanDecisionPayload(decision.payload)!;
    if (payload.action !== "regenerate") {
      await port.commit(consumed.state, active.revision);
      if (payload.action === "approve") return yield* this.run(ctx, port, consumed.state);
      return yield* finish(
        ctx,
        consumed.state,
        label(this.labels(active), "turnPlanUpdated", {
          revision: consumed.state.plan!.revision,
        }),
      );
    }
    const preset = payload.preset ?? active.plan!.preset;
    checkReplanBudget(active.budget, preset);
    const scope = preflightScope(ctx.searchMode, this.sources());
    yield { type: "status", message: "Regenerating the research plan…" };
    const generationsUsed = consumed.state.plan!.generationsUsed;
    let regenerated;
    try {
      regenerated = await this.planService(ctx, scope, active, generationsUsed, preset).generate(
        active.question,
        payload.instruction,
        payload.instruction ? active.plan! : undefined,
      );
    } catch (error) {
      if (!isAbort(error)) await port.commit(consumed.state, active.revision);
      throw error;
    }
    const next = applyDecision(active, decision, { ...context, regenerated });
    if (!next.ok) throw deepResearchRejected(next.code, next.message);
    await port.commit(next.state, active.revision);
    return yield* finish(
      ctx,
      next.state,
      label(this.labels(active), "turnPlanRegenerated", { revision: next.state.plan!.revision }),
    );
  }

  private async *resume(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    active: ResearchState,
  ): TurnEvents {
    if (!isExecuting(active) || active.pending !== null) {
      throw deepResearchRejected(
        "research-continue-unavailable",
        "This research is not paused; answer its pending decision or cancel it.",
      );
    }
    const replannable = active.phase !== "discovering" && active.reportFailure === undefined;
    if (replannable && isPlanStale(active.plan!, this.now())) {
      const asked: ResearchState = {
        ...active,
        revision: active.revision + 1,
        pending: {
          decisionId: this.createId("decision"),
          kind: "stale-plan",
          artifactRevision: active.plan!.revision,
        },
        updatedAt: this.now(),
      };
      await port.commit(asked, active.revision);
      return yield* finish(ctx, asked, this.labels(active).turnPlanStale);
    }
    return yield* this.run(ctx, port, active);
  }

  private reportNow(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    active: ResearchState | null,
    researchId: string,
  ): TurnEvents {
    if (active?.researchId !== researchId || !canReportFromCollected(active)) {
      throw deepResearchRejected(
        "research-report-unavailable",
        "There is nothing to write a report from yet.",
      );
    }
    return runApprovedTurn(this.deps, ctx, port, active, (prefix) => this.createId(prefix), {
      reportNow: true,
    });
  }

  private async *decideStale(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    active: ResearchState,
    decision: ResearchDecision,
  ): TurnEvents {
    const payload = parseStalePlanPayload(decision.payload);
    if (payload === null) {
      throw deepResearchRejected("research-invalid-decision", "The decision is malformed.");
    }
    if (payload.action === "cancel") {
      const labels = this.labels(active);
      const cancelled = endResearch(active, "cancelled", labels.cancelledByUser, this.now());
      await port.commit(cancelled, active.revision);
      return yield* finish(ctx, cancelled, labels.turnCancelled);
    }
    if (payload.action === "continue") {
      const resumed = {
        ...active,
        revision: active.revision + 1,
        pending: null,
        updatedAt: this.now(),
      };
      await port.commit(resumed, active.revision);
      return yield* this.run(ctx, port, resumed);
    }
    const plan = active.plan!;
    const preset = payload.preset ?? plan.preset;
    checkReplanBudget(active.budget, preset);
    const scope = preflightScope(ctx.searchMode, this.sources());
    yield { type: "status", message: "Regenerating the research plan…" };
    const generationsUsed = Math.min(plan.generationsUsed + 1, STORED_GENERATIONS_CAP);
    const regenerated = await this.planService(
      ctx,
      scope,
      active,
      generationsUsed,
      preset,
    ).generate(
      active.question,
      payload.instruction ?? null,
      payload.instruction ? plan : undefined,
    );
    const review = withPlanForReview(
      {
        ...active,
        executions: [],
        sessionByBranch: {},
        verification: null,
        discovery: null,
        review: null,
        reportReview: null,
        budget: reopenedBudget(active, this.deps.now),
      },
      { ...regenerated, revision: plan.revision + 1 },
      this.createId("decision"),
      this.now(),
    );
    await port.commit(review, active.revision);
    return yield* finish(ctx, review, this.labels(active).turnNewPlan);
  }

  private run(
    ctx: ResearchExecutionContext,
    port: ResearchStatePort,
    approved: ResearchState,
  ): TurnEvents {
    return runApprovedTurn(this.deps, ctx, port, approved, (prefix) => this.createId(prefix));
  }

  private planService(
    ctx: ResearchExecutionContext,
    scope: ReturnType<typeof preflightScope>,
    research: ResearchState,
    generationsUsed: number,
    preset: ResearchPreset,
  ): ResearchPlanService {
    const recorder = turnRecorderOf(ctx);
    return new ResearchPlanService({
      chatModel: this.deps.chatModel,
      model: this.deps.chatModelName,
      chatOptions: this.deps.chatOptions,
      ...(ctx.request.chatHistory ? { chatHistory: ctx.request.chatHistory } : {}),
      ...(ctx.request.signal ? { signal: ctx.request.signal } : {}),
      chatScope: scope,
      preset,
      generationsUsed,
      brief: research.brief,
      labels: this.labels(research),
      createId: () => this.createId("plan"),
      now: () => this.deps.now(),
      ...(recorder ? { onPrompt: (prompt) => recorder.recordPrompt(prompt) } : {}),
    });
  }

  private sources(): ResearchSources {
    return {
      toolCalls: this.deps.toolCapabilities.calls,
      index: this.deps.hasIndex,
      web: this.deps.hasWeb,
    };
  }

  private labels(state: Pick<ResearchState, "question" | "language">): ResearchLabels {
    return this.deps.researchLabels.labelsFor(researchLanguageOf(state));
  }

  private now(): string {
    return this.deps.now().toISOString();
  }

  private createId(prefix: string): string {
    return `${prefix}-${this.deps.createId?.() ?? crypto.randomUUID()}`;
  }
}
