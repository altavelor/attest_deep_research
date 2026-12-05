import {
  blockDependants,
  boundedReason,
  BRANCH_CLAIMS_INSTRUCTION,
  DEFAULT_RESEARCH_LANGUAGE,
  ENGLISH_RESEARCH_LABELS,
  label,
  branchTaskText,
  BRANCH_TASK_WRAPPER_CHARS,
  closedTaskPart,
  composeHandoff,
  dependencyGapText,
  dependencyGapTitles,
  MAX_BRANCH_BRIEF_CHARS,
  MAX_COMPOSED_BRANCH_TASK_CHARS,
  nextReadyExecution,
  type BranchAllocation,
  type BranchExecution,
  type BranchHandoff,
  type ResearchBudgetOwner,
  type ResearchPlan,
  type ResearchWork,
  type ResearchLabels,
} from "@core/research/deepResearch";
import { redactSensitiveText } from "@shared";
import {
  BranchNoFindingsError,
  BranchUnavailableError,
  UnusableBranchSessionError,
  type BranchRunner,
} from "./branchRunner";

export interface ResearchSchedulerRunners {
  main: BranchRunner;
  subAgent?: BranchRunner;
  releaseSession?(branchId: string): void;
}

export interface ResearchSchedulerDeps {
  language?: string;
  labels?: ResearchLabels;
  plan: ResearchPlan;
  executions: readonly BranchExecution[];
  owner: ResearchBudgetOwner;
  runners: ResearchSchedulerRunners;
  waveSize: number;
  signal: AbortSignal;
  setTimer(delayMs: number, callback: () => void): () => void;
  barrier(executions: readonly BranchExecution[]): Promise<void>;
  onStatus?(message: string): void;
  admit?(execution: BranchExecution): boolean;
}

interface Flight {
  work: ResearchWork;
  allocation: BranchAllocation;
  runner: BranchRunner;
  abandon(): void;
  done: Promise<FlightResult>;
}

interface Admission {
  work: ResearchWork;
  allocation: BranchAllocation;
  runner: BranchRunner;
  renewed?: true;
}

interface FlightResult {
  flight: Flight;
  finding: BranchExecution["finding"];
  error: unknown;
  abandoned?: true;
}

export const STOP_SETTLE_MS = 10_000;

/**
 * Runs research works in waves in dependency and priority order, in child sessions with a sub-agent
 * runner and otherwise one at a time on the main path, with a barrier before and after each attempt.
 * A user stop leaves its open allocations for the next turn, a budget closure settles them, and an
 * attempt still unsettled at the settle deadline is abandoned. Unadmitted works stay pending, and
 * works only the plan review reserve denies are set aside as deferred.
 */
export class ResearchScheduler {
  private executions: BranchExecution[];
  private readonly flights = new Map<string, Flight>();
  private readonly renewed = new Set<string>();
  private readonly deferredWorks = new Set<string>();
  private cancelDeadline: (() => void) | null = null;
  private readonly onAbort = (): void => {
    this.cancelDeadline ??= this.deps.setTimer(STOP_SETTLE_MS, () => {
      for (const flight of this.flights.values()) flight.abandon();
    });
  };

  constructor(private readonly deps: ResearchSchedulerDeps) {
    this.executions = [...deps.executions];
    if (deps.signal.aborted) this.onAbort();
    else deps.signal.addEventListener("abort", this.onAbort, { once: true });
  }

  async run(works: readonly ResearchWork[]): Promise<readonly BranchExecution[]> {
    const { signal } = this.deps;
    const byId = new Map(works.map((work) => [work.workId, work]));
    this.deferredWorks.clear();
    let userStop: unknown = null;
    for (;;) {
      const blocked = blockDependants(this.executions, this.deps.plan, this.labels());
      if (blocked.some((entry, index) => entry !== this.executions[index])) {
        await this.commit(blocked);
      }
      if (!signal.aborted && (await this.launch(byId))) continue;
      if (this.flights.size === 0) break;
      const settled = await Promise.race([...this.flights.values()].map((flight) => flight.done));
      this.flights.delete(settled.flight.work.workId);
      const stopped = await this.settle(settled);
      if (stopped && userStop === null) userStop = settled.error;
    }
    if (userStop !== null) {
      await this.commit(this.executions);
      throw userStop;
    }
    return this.executions;
  }

  /** Returns the works of the last run that only the plan review reserve denied. */
  deferred(): ReadonlySet<string> {
    return new Set(this.deferredWorks);
  }

  /** Waits until every attempt still in flight has settled or was abandoned after the caller aborted the signal. */
  async drain(): Promise<void> {
    await Promise.all([...this.flights.values()].map((flight) => flight.done));
    this.cancelDeadline?.();
    this.deps.signal.removeEventListener("abort", this.onAbort);
  }

  /** Starts every ready work that may start; true when it closed a work that is out of attempts. */
  private async launch(byId: ReadonlyMap<string, ResearchWork>): Promise<boolean> {
    const { plan, owner } = this.deps;
    const admitted: Admission[] = [];
    const exhaustedWorks = new Map<string, Partial<BranchExecution>>();
    const busyBranches = new Set([...this.flights.values()].map(({ work }) => work.branchId));
    while (this.flights.size + admitted.length < this.deps.waveSize) {
      const next = nextReadyExecution(
        this.executions.filter(
          (entry) =>
            entry.state !== "pending" ||
            (byId.has(entry.workId) &&
              !busyBranches.has(entry.branchId) &&
              !exhaustedWorks.has(entry.workId) &&
              !this.deferredWorks.has(entry.workId) &&
              (this.deps.admit?.(entry) ?? true)),
        ),
        plan,
      );
      if (!next) break;
      const runner = this.runnerFor(admitted);
      if (!runner) break;
      const work = byId.get(next.workId)!;
      const granted = owner.allocate(
        work.workId,
        work.branchId,
        work.kind === "test" ? work.workId : work.branchId,
        plan.branches.find((branch) => branch.branchId === work.branchId)?.origin === "review",
      );
      if (!granted.ok) {
        if (granted.dimension === "plan-reserve") {
          this.deferredWorks.add(work.workId);
          continue;
        }
        if (granted.dimension !== "branch-attempts") break;
        exhaustedWorks.set(
          work.workId,
          exhausted(
            plan,
            next,
            work.kind === "test"
              ? "No attempts remain for this test."
              : "No attempts remain for this branch.",
          ),
        );
        continue;
      }
      busyBranches.add(work.branchId);
      admitted.push({ work, allocation: granted.allocation, runner });
    }
    await this.start(admitted, exhaustedWorks);
    return exhaustedWorks.size > 0;
  }

  private async start(
    admitted: readonly Admission[],
    exhaustedWorks: ReadonlyMap<string, Partial<BranchExecution>> = new Map(),
  ): Promise<void> {
    if (admitted.length === 0 && exhaustedWorks.size === 0) return;
    await this.commit(
      this.executions.map((entry) => {
        const own = admitted.find((item) => item.work.workId === entry.workId);
        if (own) {
          return {
            ...entry,
            state: "running",
            path: own.runner.path,
            attempts: own.allocation.attempt,
            terminalReason: null,
            runRef: undefined,
          };
        }
        const patch = exhaustedWorks.get(entry.workId);
        return patch ? { ...entry, ...patch } : entry;
      }),
    );
    for (const { work, allocation, runner, renewed } of admitted) {
      if (!renewed) {
        this.deps.onStatus?.(`Researching: ${titleOf(this.deps.plan, work.branchId)}`);
      }
      const flight: Flight = {
        work,
        allocation,
        runner,
        abandon: () => undefined,
        done: null as unknown as Flight["done"],
      };
      const abandoned = new Promise<FlightResult>((resolve) => {
        flight.abandon = () =>
          resolve({ flight, finding: null, error: this.deps.signal.reason, abandoned: true });
      });
      const ran = runner.run(this.dispatchedWork(work), allocation, this.deps.signal).then(
        (finding): FlightResult => ({ flight, finding, error: null }),
        (error: unknown): FlightResult => ({
          flight,
          finding: null,
          error: error ?? new Error("failed"),
        }),
      );
      flight.done = Promise.race([ran, abandoned]);
      this.flights.set(work.workId, flight);
    }
  }

  /**
   * Returns a work as it is dispatched: with its full task and, when its branch receives results, the
   * sources behind the markers its answer may hold.
   */
  private dispatchedWork(work: ResearchWork): ResearchWork {
    const handoff = this.handoffOf(work);
    return {
      ...work,
      task: branchTaskText(
        this.dispatchedTask(work, handoff?.text ?? ""),
        this.deps.language ?? DEFAULT_RESEARCH_LANGUAGE,
      ),
      ...(handoff ? { priorCitations: handoff.priorCitations } : {}),
    };
  }

  /**
   * Returns what a work receives from other branches, or null for a work of a branch that receives
   * nothing. Only a gather work is handed results; another work of a receiving branch gets no source
   * for any marker, so that markers it repeats from the branch session are removed.
   */
  private handoffOf(work: ResearchWork): BranchHandoff | null {
    const { plan } = this.deps;
    if (work.kind === "gather") {
      return composeHandoff(plan, work.branchId, this.executions, redactSensitiveText);
    }
    const branch = plan.branches.find((entry) => entry.branchId === work.branchId);
    return branch?.handoffFrom?.length ? { text: "", priorCitations: {} } : null;
  }

  /**
   * Returns the bounded task of a work. A gather brief is followed by the note on the optional
   * branches it waits for that did not complete, the handed-over results and the request for claims.
   */
  private dispatchedTask(work: ResearchWork, handoff: string): string {
    if (work.kind !== "gather") {
      return dispatchedPart(work.task, MAX_COMPOSED_BRANCH_TASK_CHARS - BRANCH_TASK_WRAPPER_CHARS);
    }
    const missing = dependencyGapTitles(this.deps.plan, work.branchId, this.executions);
    const gap = dependencyGapText(missing.map((title) => redactSensitiveText(title)));
    const brief = dispatchedPart(work.task, MAX_BRANCH_BRIEF_CHARS);
    return [brief, gap, handoff, BRANCH_CLAIMS_INSTRUCTION].filter(Boolean).join("\n\n");
  }

  /** Returns the runner for the next work, or null when none may take it now. */
  private runnerFor(admitted: readonly Admission[]): BranchRunner | null {
    const { runners } = this.deps;
    if (runners.subAgent) return runners.subAgent;
    const mainBusy =
      admitted.length > 0 ||
      [...this.flights.values()].some((flight) => flight.runner.path === "main");
    return mainBusy ? null : runners.main;
  }

  /** Commits the branch barrier of one finished attempt; true when a user stop ended it. */
  private async settle(result: FlightResult): Promise<boolean> {
    const { owner, plan, signal } = this.deps;
    const { work, allocation, runner } = result.flight;
    if (result.abandoned) {
      owner.settle(allocation, null);
      await this.update(work.workId, {
        state: "pending",
        terminalReason: this.labels().attemptAbandoned,
      });
      return owner.snapshot().closed === null;
    }
    const runRef = runner.runRef?.(work.workId) ?? null;
    const ref = runRef ? { runRef } : {};
    if (result.error === null) {
      owner.settle(allocation, runner.usage?.(work.workId) ?? null);
      await this.update(work.workId, { state: "completed", finding: result.finding, ...ref });
      return false;
    }
    if (signal.aborted && owner.snapshot().closed === null) return true;
    const renewKey = `${work.workId}#${allocation.attempt}`;
    if (
      result.error instanceof UnusableBranchSessionError &&
      !signal.aborted &&
      this.deps.runners.releaseSession &&
      !this.renewed.has(renewKey)
    ) {
      this.renewed.add(renewKey);
      this.deps.runners.releaseSession(work.branchId);
      await this.start([{ work, allocation, runner, renewed: true }]);
      return false;
    }
    owner.settle(allocation, runner.usage?.(work.workId) ?? null);
    if (signal.aborted || owner.snapshot().closed) {
      await this.update(work.workId, { state: "pending", ...ref });
      return false;
    }
    const error = result.error;
    const labels = this.labels();
    const reason = boundedReason(attemptReason(error, labels));
    const retry =
      !(error instanceof BranchUnavailableError) &&
      allocation.attempt < plan.limits.attemptsPerBranch;
    const current = this.executions.find((entry) => entry.workId === work.workId)!;
    await this.update(work.workId, {
      ...(retry ? { state: "pending", terminalReason: reason } : exhausted(plan, current, reason)),
      ...ref,
    });
    return false;
  }

  private labels(): ResearchLabels {
    return this.deps.labels ?? ENGLISH_RESEARCH_LABELS;
  }

  private async update(workId: string, patch: Partial<BranchExecution>): Promise<void> {
    await this.commit(
      this.executions.map((entry) => (entry.workId === workId ? { ...entry, ...patch } : entry)),
    );
  }

  private async commit(executions: BranchExecution[]): Promise<void> {
    await this.deps.barrier(executions);
    this.executions = executions;
  }
}

/** Redacts a task part, cuts it to its bound and closes its ending without passing that bound. */
function dispatchedPart(text: string, max: number): string {
  const redacted = redactSensitiveText(text);
  const part = closedTaskPart(redacted.slice(0, max));
  return part.length <= max ? part : closedTaskPart(redacted.slice(0, max - 1));
}

function exhausted(
  plan: ResearchPlan,
  execution: BranchExecution,
  reason: string,
): Partial<BranchExecution> {
  const optional =
    plan.branches.find((branch) => branch.branchId === execution.branchId)?.priority === "optional";
  return { state: optional ? "skipped" : "failed", terminalReason: reason };
}

function titleOf(plan: ResearchPlan, branchId: string): string {
  return plan.branches.find((branch) => branch.branchId === branchId)?.title ?? branchId;
}

function attemptReason(error: unknown, labels: ResearchLabels): string {
  if (error instanceof BranchUnavailableError) return labels.branchUnavailable;
  if (error instanceof BranchNoFindingsError) return labels.noFindings;
  if (error instanceof Error) return label(labels, "attemptFailed", { reason: error.message });
  return labels.attemptFailedPlain;
}
