import type {
  BranchAllocation,
  BudgetDimension,
  ResearchBudgetState,
  ResearchLimits,
} from "./types";
import { isRetiredClosure } from "./budgetLimits";

export interface BranchUsage {
  modelRounds: number;
  searches: number;
  evidenceItems: number;
  inputTokens?: number;
  outputTokens?: number;
  fetches?: number;
  sources?: number;
  toolCounts?: Readonly<Record<string, number>>;
}

export interface BudgetReserve {
  searches: number;
  modelRounds: number;
  steps: number;
}

export type AllocationResult =
  | { ok: true; allocation: BranchAllocation }
  | {
      ok: false;
      dimension:
        BudgetDimension | "branch-attempts" | "closed" | "reserved" | "plan-reserve" | "held";
    };

type ReserveUse = NonNullable<ResearchBudgetState["reserveUsed"]>;

const NO_RESERVE_USE: ReserveUse = { searches: 0, modelRounds: 0 };

/** Returns the budget snapshot of a research that has not spent anything yet. */
export function emptyBudgetState(): ResearchBudgetState {
  return {
    consumed: { branchAttempts: 0, modelRounds: 0, searches: 0, evidenceItems: 0 },
    attemptsByBranch: {},
    activeMs: 0,
    openAllocations: [],
    closed: null,
    diagnostics: { inputTokens: null, outputTokens: null, fetches: 0 },
  };
}

/**
 * The in-memory budget of one research turn and its only admission authority: it opens from the
 * stored snapshot, consumes in full every allocation a dead turn left open, and counts active time
 * between `open` and the latest snapshot only for display. Attempts are granted outside the finalization reserve
 * with at most an even share of the searches over the enabled branches. A plan review reserve, when
 * held, is open only to the attempts and the review rounds that are paid from it.
 */
export class ResearchBudgetOwner {
  private state: ResearchBudgetState = emptyBudgetState();
  private openedAtMs = 0;
  private reserve: BudgetReserve | null;

  constructor(
    private readonly limits: ResearchLimits,
    private readonly nowMs: () => number,
    private readonly enabledBranches: number = limits.branches,
    reserve?: BudgetReserve,
  ) {
    this.reserve = reserve ?? null;
  }

  /**
   * Opens the turn's budget from a snapshot and returns the allocations of a dead turn it consumed.
   * A stored closure that the current rules no longer produce reopens the budget.
   */
  open(snapshot: ResearchBudgetState | null): readonly BranchAllocation[] {
    const base = snapshot ?? emptyBudgetState();
    let consumed = { ...base.consumed };
    let reserveUsed = base.reserveUsed;
    for (const allocation of base.openAllocations) {
      consumed = addUse(consumed, allocation.modelRounds, allocation.searches);
      if (allocation.reserved) {
        reserveUsed = addReserveUse(reserveUsed, allocation.modelRounds, allocation.searches);
      }
    }
    this.state = {
      ...base,
      consumed,
      openAllocations: [],
      closed: isRetiredClosure(base.closed) ? null : base.closed,
      ...(reserveUsed && { reserveUsed }),
    };
    this.openedAtMs = this.nowMs();
    return base.openAllocations;
  }

  /**
   * Grants one attempt of a branch work, capped per key, or names the dimension that denies it,
   * which is `reserved` while open allocations may still return the missing capacity. Capacity of
   * the plan review reserve is refused as `plan-reserve`, except to an attempt paid from it, which may
   * use the larger of the unused reserve and what is left outside the held part. A full attempt, its
   * rounds and a planned search share are held for each of `held` owed required branches.
   */
  allocate(
    workId: string,
    branchId: string,
    attemptKey = branchId,
    fromReserve = false,
    held = 0,
  ): AllocationResult {
    const { consumed, attemptsByBranch, openAllocations } = this.state;
    if (this.state.closed) return { ok: false, dimension: "closed" };
    if ((attemptsByBranch[attemptKey] ?? 0) >= this.limits.attemptsPerBranch) {
      return { ok: false, dimension: "branch-attempts" };
    }
    const openRounds = sum(openAllocations, "modelRounds");
    const rounds =
      this.limits.modelRoundsTotal -
      this.limits.finalizationReserveRounds -
      consumed.modelRounds -
      openRounds;
    const searches =
      this.limits.searchesTotal - consumed.searches - sum(openAllocations, "searches");
    const denied: BudgetDimension | null =
      consumed.branchAttempts >= this.limits.attemptsTotal
        ? "branchAttempts"
        : rounds < 1
          ? "modelRounds"
          : searches < 1
            ? "searches"
            : null;
    if (denied) {
      const waitingForOpen =
        (denied === "branchAttempts" && openAllocations.length > 0) ||
        (denied === "modelRounds" && rounds + openRounds >= 1) ||
        (denied === "searches" && searches + sum(openAllocations, "searches") >= 1);
      if (waitingForOpen) return { ok: false, dimension: "reserved" };
      this.close("exhausted", denied);
      return { ok: false, dimension: denied };
    }
    const paid = fromReserve && this.reserve !== null;
    const kept = paid ? NO_RESERVE_USE : this.unusedReserve(openAllocations);
    if (rounds <= kept.modelRounds || searches <= kept.searches) {
      const later = this.unusedReserve([]);
      const waits =
        rounds + openRounds > later.modelRounds &&
        searches + sum(openAllocations, "searches") > later.searches;
      return { ok: false, dimension: waits ? "reserved" : "plan-reserve" };
    }
    const own = paid ? this.unusedReserve(openAllocations) : NO_RESERVE_USE;
    const freeRounds = Math.max(
      Math.min(rounds, own.modelRounds),
      rounds - kept.modelRounds - held * this.limits.modelRoundsPerAttempt,
    );
    const freeSearches = Math.max(
      Math.min(searches, own.searches),
      searches - kept.searches - held * this.searchShare(false),
    );
    const freeAttempts = this.limits.attemptsTotal - consumed.branchAttempts - held;
    if (Math.min(freeRounds, freeSearches, freeAttempts) < 1) {
      return { ok: false, dimension: "held" };
    }
    const attempt = (attemptsByBranch[attemptKey] ?? 0) + 1;
    const allocation: BranchAllocation = {
      workId,
      branchId,
      attempt,
      modelRounds: Math.min(this.limits.modelRoundsPerAttempt, freeRounds),
      searches: Math.min(this.searchShare(paid), freeSearches),
      ...(paid && { reserved: true as const }),
    };
    this.state = {
      ...this.state,
      consumed: { ...consumed, branchAttempts: consumed.branchAttempts + 1 },
      attemptsByBranch: { ...attemptsByBranch, [attemptKey]: attempt },
      openAllocations: [...openAllocations, allocation],
    };
    return { ok: true, allocation };
  }

  /** Replaces an open allocation with the use the runner reported, or with the full allocation. */
  settle(allocation: BranchAllocation, usage: BranchUsage | null): void {
    const rounds = usage
      ? Math.min(usage.modelRounds, allocation.modelRounds)
      : allocation.modelRounds;
    const searches = usage ? Math.min(usage.searches, allocation.searches) : allocation.searches;
    const diagnostics = this.state.diagnostics;
    this.state = {
      ...this.state,
      consumed: addUse(this.state.consumed, rounds, searches),
      openAllocations: this.state.openAllocations.filter(
        (entry) => entry.workId !== allocation.workId || entry.attempt !== allocation.attempt,
      ),
      ...(allocation.reserved && {
        reserveUsed: addReserveUse(this.state.reserveUsed, rounds, searches),
      }),
      diagnostics: {
        inputTokens: addOptional(diagnostics.inputTokens, usage?.inputTokens),
        outputTokens: addOptional(diagnostics.outputTokens, usage?.outputTokens),
        fetches: diagnostics.fetches + (usage?.fetches ?? 0),
        ...(usage?.sources !== undefined || diagnostics.sources !== undefined
          ? { sources: (diagnostics.sources ?? 0) + (usage?.sources ?? 0) }
          : {}),
      },
    };
    if (usage?.evidenceItems) this.chargeEvidence(usage.evidenceItems);
  }

  /** Counts the evidence of a granted attempt in full, also after the budget closed, and never closes it. */
  chargeEvidence(items: number): void {
    const consumed = this.state.consumed;
    const evidenceItems = consumed.evidenceItems + items;
    this.state = { ...this.state, consumed: { ...consumed, evidenceItems } };
  }

  /** Spends hypothesis proposal rounds from the gather pool while the budget is open. */
  spendDiscovery(rounds: number): boolean {
    return this.spendGathering(rounds);
  }

  /** Spends one gathering round to assess a finished test, also after the budget closed. */
  spendAssessment(): boolean {
    return this.spendGathering(1, true);
  }

  /** Spends the model round of a plan review, which may come out of the reserve and counts as its use. */
  spendReview(): boolean {
    if (!this.spendGathering(1)) return false;
    this.state = { ...this.state, reserveUsed: addReserveUse(this.state.reserveUsed, 1, 0) };
    return true;
  }

  /** Gives up the plan review reserve, so that every later attempt may use all that is left. */
  releaseReserve(): void {
    this.reserve = null;
  }

  private spendGathering(rounds: number, allowAfterClosure = false): boolean {
    if (this.state.closed && !allowAfterClosure) return false;
    const available =
      this.limits.modelRoundsTotal -
      this.limits.finalizationReserveRounds -
      this.state.consumed.modelRounds -
      sum(this.state.openAllocations, "modelRounds");
    if (available < rounds) return false;
    this.state = { ...this.state, consumed: addUse(this.state.consumed, rounds, 0) };
    return true;
  }

  /** Spends finalization rounds for verification or synthesis; false when none remain. */
  spendFinalization(rounds: number): boolean {
    const remaining = this.limits.modelRoundsTotal - this.state.consumed.modelRounds;
    if (remaining < rounds) return false;
    this.state = { ...this.state, consumed: addUse(this.state.consumed, rounds, 0) };
    return true;
  }

  /** Closes the budget for the rest of the research; the first reason is kept. */
  close(reason: "exhausted" | "user", dimension: string | null = null): void {
    if (this.state.closed) return;
    this.state = { ...this.state, closed: { reason, dimension } };
  }

  /**
   * Returns the attempts that new tests may still take: the total less the consumed ones and the
   * attempts kept for the verification follow-ups of a multi-cycle research, never below zero.
   */
  freeAttempts(): number {
    const reserve = this.limits.researchCycles > 1 ? this.limits.verificationFollowUps : 0;
    return Math.max(0, this.limits.attemptsTotal - this.state.consumed.branchAttempts - reserve);
  }

  /** Returns the snapshot to store at a barrier, with active time counted up to now. */
  snapshot(): ResearchBudgetState {
    return { ...this.state, activeMs: this.activeMs() };
  }

  /** Returns the part of the held reserve that neither its use nor open reserved attempts cover. */
  private unusedReserve(openAllocations: readonly BranchAllocation[]): ReserveUse {
    if (!this.reserve) return NO_RESERVE_USE;
    const used = this.state.reserveUsed ?? NO_RESERVE_USE;
    const open = openAllocations.filter((allocation) => allocation.reserved);
    return {
      modelRounds: Math.max(
        0,
        this.reserve.modelRounds - used.modelRounds - sum(open, "modelRounds"),
      ),
      searches: Math.max(0, this.reserve.searches - used.searches - sum(open, "searches")),
    };
  }

  private searchShare(paid: boolean): number {
    if (paid) return Math.ceil(this.reserve!.searches / Math.max(1, this.reserve!.steps));
    const shared = this.limits.searchesTotal - (this.reserve?.searches ?? 0);
    return Math.ceil(shared / Math.max(1, this.enabledBranches));
  }

  private activeMs(): number {
    return this.state.activeMs + Math.max(0, this.nowMs() - this.openedAtMs);
  }
}

function addReserveUse(
  used: ReserveUse | undefined,
  modelRounds: number,
  searches: number,
): ReserveUse {
  return {
    modelRounds: (used?.modelRounds ?? 0) + modelRounds,
    searches: (used?.searches ?? 0) + searches,
  };
}

function addUse(
  consumed: Readonly<Record<BudgetDimension, number>>,
  rounds: number,
  searches: number,
): Record<BudgetDimension, number> {
  return {
    ...consumed,
    modelRounds: consumed.modelRounds + rounds,
    searches: consumed.searches + searches,
  };
}

function sum(allocations: readonly BranchAllocation[], key: "modelRounds" | "searches"): number {
  return allocations.reduce((total, allocation) => total + allocation[key], 0);
}

function addOptional(total: number | null, value: number | undefined): number | null {
  return value === undefined ? total : (total ?? 0) + value;
}
