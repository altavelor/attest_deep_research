import type { ResearchStreamEvent } from "@application/contracts/research";
import type { ResearchStatePort } from "@application/ports/researchState";
import type { ResearchAnswer } from "@core/answer";
import { formatCitation } from "@core/retrieval";
import {
  PLAN_REVIEW_LIMITS,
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
import { SubAgentBranchRunner } from "./SubAgentBranchRunner";
import { ReportSynthesisService } from "./ReportSynthesisService";
import { ResearchDiscoveryService } from "./ResearchDiscoveryService";
import { ResearchReviewService } from "./ResearchReviewService";
import { pumpEvents } from "./eventPump";
import { runResearch, type ResearchRunDeps, type ResearchRunResult } from "./researchRun";
import { defaultTimer, referenceEvent } from "./strategyHelpers";
import { preflightScope, readableScope } from "./deepResearchTurns";
import { turnRecorderOf } from "./DeepResearchTurnRecorder";
import { findReportImages } from "./reportImages";

export type TurnEvents = AsyncGenerator<ResearchStreamEvent, ResearchStrategyOutcome>;

export type AnsweredDecision = Pick<
  ResearchRunDeps,
  "observation" | "planReviewAnswered" | "reportNow"
>;

/**
 * Runs an approved research within one turn with the branch runners of the chat, the evidence
 * verifier and the report synthesis, forwarding progress events and ending with the report or the
 * failure of the research. A report written from what was collected needs no readable source.
 */
export async function* runApprovedTurn(
  deps: DeepResearchStrategyDeps,
  ctx: ResearchExecutionContext,
  port: ResearchStatePort,
  approved: ResearchState,
  createId: (prefix: string) => string,
  answered: AnsweredDecision = {},
): TurnEvents {
  const scope = answered.reportNow
    ? readableScope(ctx.searchMode, sourcesOf(deps))
    : preflightScope(ctx.searchMode, sourcesOf(deps));
  const imageSearch = deps.imageSearch;
  const signal = ctx.request.signal;
  let finalAnswer: ResearchAnswer | null = null;
  const labels = deps.researchLabels.labelsFor(researchLanguageOf(approved));
  const runFrom = (start: ResearchState, answeredNow: AnsweredDecision) => {
    const imagesAvailable =
      scope !== null &&
      scope !== "indexOnly" &&
      start.plan!.branches.some((branch) => branch.enabled && branch.sourceScope !== "indexOnly") &&
      imageSearch &&
      imageSearch.enabledImageSources().length > 0;
    return pumpEvents<ResearchStreamEvent, ResearchRunResult>((push) => {
      const recorder = turnRecorderOf(ctx);
      const mainRunner = new MainBranchRunner({
        engine: deps.createBranchEngine(),
        sources: deps.branchSources,
        web: ctx.retrieval.web,
        ...(ctx.request.pageCaches ? { pageCaches: ctx.request.pageCaches } : {}),
        chatScope: scope,
        branches: start.plan!.branches,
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
                    delegator: (branch, allocation) => delegated.delegator(branch, allocation),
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
        labels,
        synthesis: new ReportSynthesisService({
          chatModel: deps.chatModel,
          model: deps.chatModelName,
          chatOptions: deps.chatOptions,
        }),
        createDiscovery: (options) =>
          new ResearchDiscoveryService({
            chatModel: deps.chatModel,
            model: deps.chatModelName,
            chatOptions: deps.chatOptions,
            createId,
            now: () => deps.now().toISOString(),
            ...options,
          }),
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
  const maxRepeats = PLAN_REVIEW_LIMITS[approved.plan!.preset].reviews + 1;
  const restartOf = async (run: ResearchRunResult): Promise<ResearchState | null> => {
    if (run.restart) return run.restart;
    const auto = ctx.request.researchPlanModeOf?.(approved.researchId) === "auto";
    if (!auto || run.state.pending?.kind !== "plan-review") return null;
    signal?.throwIfAborted();
    return answerPlanReviewAutomatically(port, run.state, deps.now().toISOString(), labels);
  };
  let result = yield* runFrom(approved, answered);
  for (let repeats = 0; repeats < maxRepeats; repeats++) {
    const next = await restartOf(result);
    if (!next) break;
    yield referenceEvent(next);
    result = yield* runFrom(next, {});
  }
  if (result.state.pending?.kind === "stale-plan") {
    return yield* finish(
      ctx,
      result.state,
      answered.observation ? labels.turnObservationStale : labels.turnPlanStale,
    );
  }
  if (result.state.phase === "awaiting-observation") {
    const test = result.state.discovery!.tests.find(
      (entry) => entry.testId === result.state.pending?.subjectId,
    )!;
    return yield* finish(
      ctx,
      result.state,
      label(labels, "turnNeedsObservation", { method: test.method }),
    );
  }
  if (result.state.pending?.kind === "plan-review") {
    const { add, cancel } = result.state.review!.proposal!;
    return yield* finish(
      ctx,
      result.state,
      label(labels, "turnPlanReview", { count: add.length + cancel.length }),
    );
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
function withEvidenceCitations(answer: ResearchAnswer): ResearchAnswer {
  const evidence = answer.evidence ?? [];
  return {
    ...answer,
    citations: evidence.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
  };
}

function sourcesOf(deps: DeepResearchStrategyDeps) {
  return {
    toolCalls: deps.toolCapabilities.calls,
    index: deps.hasIndex,
    web: deps.hasWeb,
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
