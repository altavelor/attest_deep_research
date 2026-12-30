import type { ResearchStreamEvent } from "@application/contracts/research";
import type { ResearchStatePort } from "@application/ports/researchState";
import type { ResearchAnswer } from "@core/answer";
import { formatCitation } from "@core/retrieval";
import { mcpPageSources } from "@core/mcp";
import type { McpTurnToolset } from "@application/ports/mcp";
import type { ChatWebPages } from "@application/ports";
import type { BranchPageReading } from "@core/research/deepResearch";
import { pageToolSetFor } from "@core/research";
import {
  PLAN_REVIEW_LIMITS,
  REPORT_REVIEW_LIMITS,
  label,
  researchLanguageOf,
  type ResearchState,
} from "@core/research/deepResearch";
import type {
  ResearchExecutionContext,
  ResearchStrategyOutcome,
} from "../strategies/ResearchStrategy";
import type { DeepResearchStrategyDeps } from "./DeepResearchStrategy";
import { answerPlanReviewAutomatically } from "./autoPlanReview";
import { MainBranchRunner } from "./MainBranchRunner";
import { serialMcpToolset } from "./serialMcpToolset";
import { SubAgentBranchRunner } from "./SubAgentBranchRunner";
import { ReportReviewService } from "./ReportReviewService";
import { ReportSynthesisService } from "./ReportSynthesisService";
import { ResearchReviewService } from "./ResearchReviewService";
import { pumpEvents } from "./eventPump";
import { runResearch, type ResearchRunDeps, type ResearchRunResult } from "./researchRun";
import { defaultTimer, referenceEvent } from "./strategyHelpers";
import { preflightScope, readableScope } from "./deepResearchTurns";
import { turnRecorderOf } from "./DeepResearchTurnRecorder";
import { findReportImages } from "./reportImages";

export type TurnEvents = AsyncGenerator<ResearchStreamEvent, ResearchStrategyOutcome>;

export type AnsweredDecision = Pick<ResearchRunDeps, "planReviewAnswered" | "reportNow">;

/**
 * Names how the branches of a run read the pages it keeps: web pages through the index when the
 * run reads the web, otherwise the saved results of a source MCP server. A run with neither
 * leaves the field out.
 */
export function pageReadingOf(
  readsWeb: boolean,
  webPages: ChatWebPages | undefined,
  mcp: McpTurnToolset | undefined,
): { pageReading?: BranchPageReading } {
  if (!webPages) return {};
  if (readsWeb) return webPages.direct ? {} : { pageReading: "indexed" };
  if (!mcp || !mcpPageSources(mcp.sources())) return {};
  return { pageReading: webPages.direct ? "mcp-direct" : "mcp-indexed" };
}

/**
 * Runs an approved research within one turn with the branch runners of the chat, the evidence
 * verifier and the report synthesis, forwarding progress events and ending with the report, the
 * failure of the research or the message of a report to write again. Writing a report from what
 * was collected, at once or again, needs no readable source.
 */
export async function* runApprovedTurn(
  deps: DeepResearchStrategyDeps,
  ctx: ResearchExecutionContext,
  port: ResearchStatePort,
  approved: ResearchState,
  createId: (prefix: string) => string,
  answered: AnsweredDecision = {},
): TurnEvents {
  const rewriting = approved.phase === "synthesizing" && approved.reportFailure !== undefined;
  const sources = sourcesOf(deps, ctx);
  const scope =
    answered.reportNow || rewriting
      ? readableScope(ctx.searchMode, sources)
      : preflightScope(ctx.searchMode, sources);
  const readsWeb = scope !== null && scope !== "indexOnly" && scope !== "mcpOnly";
  const imageSearch = deps.imageSearch;
  const signal = ctx.request.signal;
  const { preset } = approved.plan!;
  const pageToolSet = pageToolSetFor(preset);
  const mcp = ctx.request.mcp && sources.mcp ? serialMcpToolset(ctx.request.mcp) : undefined;
  ctx.request.subAgentParent?.bindExecution(
    deps.branchExecution(ctx.retrieval.web, pageToolSet, mcp),
  );
  let finalAnswer: ResearchAnswer | null = null;
  const labels = deps.researchLabels.labelsFor(researchLanguageOf(approved));
  const runFrom = (start: ResearchState, answeredNow: AnsweredDecision) => {
    const imagesAvailable =
      readsWeb &&
      start.plan!.branches.some((branch) => branch.enabled && branch.sourceScope !== "indexOnly") &&
      imageSearch &&
      imageSearch.enabledImageSources().length > 0;
    return pumpEvents<ResearchStreamEvent, ResearchRunResult>((push) => {
      const recorder = turnRecorderOf(ctx);
      const mainRunner = new MainBranchRunner({
        engine: deps.createBranchEngine(),
        sources: { ...deps.branchSources, pageToolSet },
        web: ctx.retrieval.web,
        chatScope: scope,
        branches: start.plan!.branches,
        ...(mcp ? { mcp } : {}),
        ...(ctx.request.finalizeAnswer ? { registerAnswer: ctx.request.finalizeAnswer } : {}),
        onEvent: push,
        now: deps.now,
      });
      const runner = recorder?.observeRunner(mainRunner) ?? mainRunner;
      const delegated = ctx.request.subAgentResearch;
      const parent = ctx.request.subAgentParent;
      return runResearch(start, {
        port,
        runner,
        ...(delegated && parent
          ? {
              subAgents: {
                attach: (permits) => delegated.attachBudget(permits),
                createRunner: (sessionOf) => {
                  const subAgent = new SubAgentBranchRunner({
                    branches: start.plan!.branches,
                    delegator: (branch, allocation) =>
                      delegated.delegator(branch, allocation, { mcpTools: sources.mcp }),
                    resolver: parent.resolver,
                    sessionOf,
                    ...(parent.listSessions ? { listSessions: parent.listSessions } : {}),
                  });
                  return recorder?.observeRunner(subAgent) ?? subAgent;
                },
              },
            }
          : {}),
        parallelRequests: deps.toolCapabilities.parallelCalls,
        ...pageReadingOf(readsWeb, deps.branchSources.webPages, mcp),
        labels,
        synthesis: new ReportSynthesisService({
          chatModel: deps.chatModel,
          model: deps.chatModelName,
          chatOptions: deps.chatOptions,
        }),
        createReportReview: () =>
          new ReportReviewService({
            chatModel: deps.chatModel,
            model: deps.chatModelName,
            chatOptions: deps.chatOptions,
            ...(recorder ? { observe: (call) => recorder.observeReview(call) } : {}),
          }),
        ...(recorder ? { observeReview: (call) => recorder.observeReview(call) } : {}),
        planReview: {
          mode: () => ctx.request.researchPlanModeOf?.(approved.researchId) ?? "strict",
          createService: (options) =>
            new ResearchReviewService({
              chatModel: deps.chatModel,
              model: deps.chatModelName,
              chatOptions: deps.chatOptions,
              ...options,
            }),
        },
        ...answeredNow,
        ...(signal ? { signal } : {}),
        ...(ctx.request.resolveEvidence ? { resolveEvidence: ctx.request.resolveEvidence } : {}),
        ...(imagesAvailable
          ? {
              findReportImages: (requests, signal) =>
                findReportImages(imageSearch, requests, signal),
            }
          : {}),
        finalizeReport: (markdown, artifacts) => {
          const answer: ResearchAnswer = {
            question: approved.question,
            answer: markdown,
            citations: [],
            evidence: [],
            followUpQuestions: [],
            ...(artifacts.length > 0 ? { artifacts: [...artifacts] } : {}),
            createdAt: deps.now().toISOString(),
          };
          finalAnswer = withEvidenceCitations(ctx.request.finalizeAnswer?.(answer) ?? answer);
          return finalAnswer.answer;
        },
        now: deps.now,
        setTimer: deps.setTimer ?? defaultTimer,
        createId: createId,
        onState: (state) => push(referenceEvent(state)),
        onStatus: (message) => push({ type: "status", message }),
        onActivity: (activity) => {
          deps.onStage?.(activity.stage);
          push({ type: "research-activity", activity });
        },
      });
    });
  };
  const maxRepeats = PLAN_REVIEW_LIMITS[preset].reviews + REPORT_REVIEW_LIMITS[preset].rounds + 1;
  const restartOf = async (run: ResearchRunResult): Promise<ResearchState | null> => {
    const auto = ctx.request.researchPlanModeOf?.(approved.researchId) === "auto";
    if (!run.restart && !(auto && run.state.pending?.kind === "plan-review")) return null;
    signal?.throwIfAborted();
    return (
      run.restart ??
      answerPlanReviewAutomatically(port, run.state, deps.now().toISOString(), labels)
    );
  };
  let result = yield* runFrom(approved, answered);
  for (let repeats = 0; repeats < maxRepeats; repeats++) {
    const next = await restartOf(result);
    if (!next) break;
    yield referenceEvent(next);
    result = yield* runFrom(next, {});
  }
  if (result.state.pending?.kind === "stale-plan") {
    return yield* finish(ctx, result.state, labels.turnPlanStale);
  }
  if (result.state.pending?.kind === "plan-review") {
    const { add, cancel } = result.state.review!.proposal!;
    return yield* finish(
      ctx,
      result.state,
      label(labels, "turnPlanReview", { count: add.length + cancel.length }),
    );
  }
  if (result.state.pending?.kind === "report-review") {
    const count = result.state.reportReview!.rounds.at(-1)!.proposal!.length;
    return yield* finish(ctx, result.state, label(labels, "turnReportReview", { count }));
  }
  if (result.unwritten) {
    return yield* finish(ctx, result.state, result.unwritten.message, finalAnswer ?? undefined);
  }
  if (!result.report) {
    return yield* finish(
      ctx,
      result.state,
      label(labels, "turnFailed", { reason: result.state.terminalReason ?? "" }),
    );
  }
  return yield* finish(ctx, result.state, result.report.markdown, finalAnswer ?? undefined);
}

/** Cites every source the finalized report resolved, so its tokens render as citations. */
export function withEvidenceCitations(answer: ResearchAnswer): ResearchAnswer {
  const evidence = answer.evidence ?? [];
  return {
    ...answer,
    citations: evidence.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
  };
}

/** Gathers what a turn can read: tool calling, the built-in sources and any offered MCP tool. */
export function sourcesOf(deps: DeepResearchStrategyDeps, ctx: ResearchExecutionContext) {
  return {
    toolCalls: deps.toolCapabilities.calls,
    index: deps.hasIndex,
    web:
      deps.hasWeb ||
      (deps.branchSources.webPageReader?.fetchPage !== undefined &&
        ctx.request.mcp?.sources().some((source) => source.role === "web-search") === true),
    mcp: (ctx.request.mcp?.sources().length ?? 0) > 0,
  };
}

/** Ends a research turn with its reference event and the turn's answer text. */
export async function* finish(
  ctx: ResearchExecutionContext,
  state: ResearchState,
  text: string,
  report?: ResearchAnswer,
): TurnEvents {
  const answer = report ?? {
    question: ctx.question,
    answer: text,
    citations: [],
    followUpQuestions: [],
    createdAt: state.updatedAt,
  };
  yield referenceEvent(state);
  yield { type: "delta", content: answer.answer };
  yield { type: "complete", answer };
  return { kind: "completed" };
}
