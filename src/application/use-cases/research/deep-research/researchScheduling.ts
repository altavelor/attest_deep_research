import type {
  BranchExecution,
  ResearchBudgetOwner,
  ResearchPlan,
  ResearchLabels,
  ResearchWork,
  BranchPageReading,
} from "@core/research/deepResearch";
import { ResearchScheduler, type ResearchSchedulerRunners } from "./ResearchScheduler";

export interface SchedulingPhase {
  language?: string;
  pageReading?: BranchPageReading;
  labels?: ResearchLabels;
  plan: ResearchPlan;
  executions: readonly BranchExecution[];
  works: readonly ResearchWork[];
  owner: ResearchBudgetOwner;
  runners: ResearchSchedulerRunners;
  waveSize: number;
  turnSignal: AbortSignal;
  setTimer: (delayMs: number, callback: () => void) => () => void;
  barrier: (executions: readonly BranchExecution[]) => Promise<void>;
  onStatus: (message: string) => void;
  admit?: (execution: BranchExecution) => boolean;
}

export interface ScheduledWorks {
  executions: readonly BranchExecution[];
  deferred: ReadonlySet<string>;
  held: ReadonlySet<string>;
}

/**
 * Runs one scheduling phase of a research turn under its own abort signal, which follows the turn's
 * stop and time signal. Every exit, also a failed barrier, aborts the attempts still in flight and
 * waits until each of them has settled before it returns or rethrows.
 */
export async function runSchedulingPhase(phase: SchedulingPhase): Promise<ScheduledWorks> {
  const work = new AbortController();
  const follow = (): void => work.abort(phase.turnSignal.reason);
  if (phase.turnSignal.aborted) follow();
  phase.turnSignal.addEventListener("abort", follow);
  const scheduler = new ResearchScheduler({
    ...(phase.language ? { language: phase.language } : {}),
    ...(phase.pageReading ? { pageReading: phase.pageReading } : {}),
    ...(phase.labels ? { labels: phase.labels } : {}),
    plan: phase.plan,
    executions: phase.executions,
    owner: phase.owner,
    runners: phase.runners,
    waveSize: phase.waveSize,
    signal: work.signal,
    setTimer: phase.setTimer,
    barrier: phase.barrier,
    onStatus: phase.onStatus,
    ...(phase.admit ? { admit: phase.admit } : {}),
  });
  try {
    return {
      executions: await scheduler.run(phase.works),
      deferred: scheduler.deferred(),
      held: scheduler.held(),
    };
  } finally {
    if (!work.signal.aborted)
      work.abort(new DOMException("Research scheduling ended", "AbortError"));
    await scheduler.drain();
    phase.turnSignal.removeEventListener("abort", follow);
  }
}
