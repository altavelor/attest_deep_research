import type {
  BranchAllocation,
  BudgetDimension,
  ResearchBudgetState,
  ResearchLimits,
} from "./types";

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
      dimension: BudgetDimension | "branch-attempts" | "closed" | "reserved" | "plan-reserve";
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
 * between `open` and the latest snapshot. Attempts are granted outside the finalization reserve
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

  /** Opens the turn's budget from a snapshot and returns the allocations of a dead turn it consumed. */
  open(snapshot: ResearchBudgetState | null): readonly BranchAllocation[] {
    const base = snapshot ?? emptyBudgetState();
    let consumed = { ...base.consumed };
    let reserveUsed = base.reserveUsed;
    for (const allocation of base.openAllocations) {
      consumed = addUse(consumed, allocation.modelRounds, allocation.searches, 0);
      if (allocation.reserved) {
        reserveUsed = addReserveUse(reserveUsed, allocation.modelRounds, allocation.searches);
      }
    }
    this.state = { ...base, consumed, openAllocations: [], ...(reserveUsed && { reserveUsed }) };
    this.openedAtMs = this.nowMs();
    return base.openAllocations;
  }

  /**
   * Grants one attempt of a branch work, capped per key, or names the dimension that denies it.
   * Rounds or searches held only by open allocations are waited for, and those held only by the
   * plan review reserve are refused as `plan-reserve`; both leave the budget open. An attempt paid
   * from the reserve may use everything left.
   */
  allocate(
    workId: string,
    branchId: string,
    attemptKey = branchId,
    fromReserve = false,
  ): AllocationResult {
    const { consumed, attemptsByBranch, openAllocations } = this.state;
    if (!this.state.closed && this.remainingMs() <= 0) this.close("time");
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
            : consumed.evidenceItems >= this.limits.evidenceItemsTotal
              ? "evidenceItems"
              : null;
    if (denied) {
      const held =
        denied === "modelRounds"
          ? rounds + openRounds >= 1
          : denied === "searches" && searches + sum(openAllocations, "searches") >= 1;
      if (held) return { ok: false, dimension: "reserved" };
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
    const attempt = (attemptsByBranch[attemptKey] ?? 0) + 1;
    const allocation: BranchAllocation = {
      workId,
      branchId,
      attempt,
      modelRounds: Math.min(this.limits.modelRoundsPerAttempt, rounds - kept.modelRounds),
      searches: Math.min(this.searchShare(paid), searches - kept.searches),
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
      consumed: addUse(this.state.consumed, rounds, searches, usage?.evidenceItems ?? 0),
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
  }

  /**
   * Charges evidence items a child appends. Items beyond the total are denied, and reaching or
   * exceeding the total closes the budget for the rest of the research.
   */
  chargeEvidence(items: number): boolean {
    if (this.state.closed) return false;
    const consumed = this.state.consumed;
    const total = this.limits.evidenceItemsTotal;
    const granted = consumed.evidenceItems + items <= total;
    if (granted) this.state = { ...this.state, consumed: addUse(consumed, 0, 0, items) };
    if (this.state.consumed.evidenceItems + (granted ? 0 : items) >= total) {
      this.close("exhausted", "evidenceItems");
    }
    return granted;
  }

  /**
   * Spends main-path model rounds of hypothesis proposal and assessment from the gather pool, so
   * they never eat the finalization reserve; false when the budget is closed or no round remains.
   */
  spendDiscovery(rounds: number): boolean {
    return this.spendGathering(rounds);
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

  private spendGathering(rounds: number): boolean {
    if (!this.state.closed && this.remainingMs() <= 0) this.close("time");
    if (this.state.closed) return false;
    const available =
      this.limits.modelRoundsTotal -
      this.limits.finalizationReserveRounds -
      this.state.consumed.modelRounds -
      sum(this.state.openAllocations, "modelRounds");
    if (available < rounds) return false;
    this.state = { ...this.state, consumed: addUse(this.state.consumed, rounds, 0, 0) };
    return true;
  }

  /** Spends finalization rounds for verification or synthesis; false when none remain. */
  spendFinalization(rounds: number): boolean {
    if (this.state.closed?.reason === "time" || this.remainingMs() <= 0) return false;
    const remaining = this.limits.modelRoundsTotal - this.state.consumed.modelRounds;
    if (remaining < rounds) return false;
    this.state = { ...this.state, consumed: addUse(this.state.consumed, rounds, 0, 0) };
    return true;
  }

  /** Closes the budget for the rest of the research; the first reason is kept. */
  close(reason: "exhausted" | "time" | "user", dimension: string | null = null): void {
    if (this.state.closed) return;
    this.state = { ...this.state, closed: { reason, dimension } };
  }

  /** Returns the active execution time left before the time limit. */
  remainingMs(): number {
    return this.limits.activeExecutionMs - this.activeMs();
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
  evidenceItems: number,
): Record<BudgetDimension, number> {
  return {
    ...consumed,
    modelRounds: consumed.modelRounds + rounds,
    searches: consumed.searches + searches,
    evidenceItems: consumed.evidenceItems + evidenceItems,
  };
}

function sum(allocations: readonly BranchAllocation[], key: "modelRounds" | "searches"): number {
  return allocations.reduce((total, allocation) => total + allocation[key], 0);
}

function addOptional(total: number | null, value: number | undefined): number | null {
  return value === undefined ? total : (total ?? 0) + value;
}
