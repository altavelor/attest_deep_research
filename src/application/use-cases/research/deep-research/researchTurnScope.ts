import {
  budgetLimits,
  researchLanguageOf,
  waveSize,
  type ResearchBudgetOwner,
  type ResearchState,
} from "@core/research/deepResearch";
import { ResearchBudgetPermits } from "./ResearchBudgetPermits";
import type { ResearchSchedulerRunners } from "./ResearchScheduler";
import type { ResearchRunDeps } from "./researchRun";
import type { SchedulingPhase } from "./researchScheduling";

export interface TurnScope {
  phase: Omit<SchedulingPhase, "executions" | "works" | "admit">;
  permits: ResearchBudgetPermits;
  close(): void;
}

export type TurnScopeDeps = ResearchRunDeps & {
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
};

/**
 * Opens what the agents of one research turn run in: the abort signal that follows a user stop,
 * the budget permits with the attached sub-agent budget, and the branch runners. The caller closes
 * the scope when the turn ends.
 */
export function openTurnScope(
  start: ResearchState,
  deps: TurnScopeDeps,
  owner: ResearchBudgetOwner,
): TurnScope {
  const plan = start.plan!;
  const turn = new AbortController();
  const permits = new ResearchBudgetPermits({
    researchId: start.researchId,
    owner,
    sessionCeiling: budgetLimits(plan).childSessions,
    sessionByBranch: start.sessionByBranch,
    now: deps.now,
  });
  const stopTurn = (): void => turn.abort(deps.signal?.reason);
  deps.signal?.addEventListener("abort", stopTurn);
  const detach = deps.subAgents?.attach(permits);
  const subAgent = deps.subAgents?.createRunner(
    (branchId) => permits.sessionByBranch()[branchId] ?? null,
  );
  const runners: ResearchSchedulerRunners = {
    main: deps.runner,
    ...(subAgent ? { subAgent } : {}),
    releaseSession: (branchId) => permits.releaseSession(branchId),
  };
  return {
    phase: {
      language: researchLanguageOf(start),
      ...(deps.pageReading ? { pageReading: deps.pageReading } : {}),
      labels: deps.labels,
      plan,
      owner,
      runners,
      waveSize: waveSize(plan.limits, deps.parallelRequests === true),
      turnSignal: turn.signal,
      setTimer: deps.setTimer,
      onStatus: deps.onStatus,
      barrier: async (executions) => void (await deps.commit({ executions })),
    },
    permits,
    close: () => {
      detach?.();
      deps.signal?.removeEventListener("abort", stopTurn);
    },
  };
}
