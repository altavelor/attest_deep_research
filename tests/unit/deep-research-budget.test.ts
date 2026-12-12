import {
  ResearchBudgetOwner,
  budgetLimits,
  emptyBudgetState,
  presetFitsBudget,
  presetLimits,
  validatePlan,
  type ResearchBudgetState,
  type ResearchLimits,
} from "@core/research/deepResearch";
import { researchBranch, researchPlan } from "../support/deepResearch";

const limits: ResearchLimits = {
  ...presetLimits("balanced"),
  attemptsPerBranch: 2,
  modelRoundsPerAttempt: 12,
  modelRoundsTotal: 40,
  finalizationReserveRounds: 16,
};

function owner(spentRounds = 0, attemptsOfBranch = 0): ResearchBudgetOwner {
  const budget = new ResearchBudgetOwner(limits, () => 0);
  const base = emptyBudgetState();
  budget.open({
    ...base,
    consumed: { ...base.consumed, modelRounds: spentRounds, branchAttempts: attemptsOfBranch },
    attemptsByBranch: { "branch-1": attemptsOfBranch },
  });
  return budget;
}

describe("research budget owner", () => {
  it("grants the last attempt of a branch below its cap", () => {
    const result = owner(0, 1).allocate("w-1", "branch-1");
    expect(result).toMatchObject({ ok: true, allocation: { attempt: 2, modelRounds: 12 } });
  });

  it("denies an attempt at the branch cap without closing the budget", () => {
    const budget = owner(0, 2);
    expect(budget.allocate("w-1", "branch-1")).toEqual({ ok: false, dimension: "branch-attempts" });
    expect(budget.snapshot().closed).toBeNull();
  });

  it("counts the attempts of each attempt key apart from the branch it belongs to", () => {
    const budget = owner(0, 2);
    expect(budget.allocate("w-1", "branch-1", "test-1").ok).toBe(true);
    expect(budget.allocate("w-2", "branch-1", "test-1").ok).toBe(true);
    expect(budget.allocate("w-3", "branch-1", "test-1")).toEqual({
      ok: false,
      dimension: "branch-attempts",
    });
  });

  it("charges a review round from the gather pool, never from the finalization reserve", () => {
    const budget = owner(23);
    expect(budget.spendReview()).toBe(true);
    expect(budget.spendReview()).toBe(false);
    expect(budget.snapshot().consumed.modelRounds).toBe(24);
  });

  it("grants the single round left outside the finalization reserve", () => {
    expect(owner(23).allocate("w-1", "branch-1")).toMatchObject({
      ok: true,
      allocation: { modelRounds: 1 },
    });
  });

  it("keeps the finalization reserve away from gathering and closes the budget", () => {
    const budget = owner(24);
    expect(budget.allocate("w-1", "branch-1")).toEqual({ ok: false, dimension: "modelRounds" });
    expect(budget.snapshot().closed).toEqual({ reason: "exhausted", dimension: "modelRounds" });
    expect(budget.spendFinalization(1)).toBe(true);
  });

  it("tells whether finalization rounds are left without spending them", () => {
    const budget = owner(39);
    expect([budget.canSpendFinalization(1), budget.canSpendFinalization(2)]).toEqual([true, false]);
    expect(budget.snapshot().consumed.modelRounds).toBe(39);
  });

  it("waits for searches and rounds held by open allocations instead of closing the budget", () => {
    const budget = new ResearchBudgetOwner({ ...limits, searchesTotal: 20 }, () => 0, 1);
    budget.open(null);
    const settle = (result: ReturnType<typeof budget.allocate>, searches: number) =>
      budget.settle(result.ok ? result.allocation : (undefined as never), {
        modelRounds: 12,
        searches,
        evidenceItems: 0,
      });
    const first = budget.allocate("w-1", "branch-1");
    expect(budget.allocate("w-2", "branch-2")).toEqual({ ok: false, dimension: "reserved" });
    settle(first, 19);
    const second = budget.allocate("w-2", "branch-2");
    expect(second).toMatchObject({ ok: true, allocation: { searches: 1 } });
    expect(budget.allocate("w-3", "branch-3")).toEqual({ ok: false, dimension: "reserved" });
    expect(budget.snapshot().closed).toBeNull();
    settle(second, 1);
    expect(budget.allocate("w-3", "branch-3")).toEqual({ ok: false, dimension: "modelRounds" });
  });

  it("waits for the last allocated attempt to settle before closing on the attempt total", () => {
    const budget = new ResearchBudgetOwner({ ...limits, attemptsTotal: 1 }, () => 0);
    budget.open(null);
    const first = budget.allocate("w-1", "branch-1");
    if (!first.ok) throw new Error(first.dimension);

    expect(budget.allocate("w-2", "branch-2")).toEqual({ ok: false, dimension: "reserved" });
    expect(budget.snapshot().closed).toBeNull();

    budget.settle(first.allocation, { modelRounds: 1, searches: 0, evidenceItems: 0 });
    expect(budget.allocate("w-2", "branch-2")).toEqual({
      ok: false,
      dimension: "branchAttempts",
    });
    expect(budget.snapshot().closed).toEqual({ reason: "exhausted", dimension: "branchAttempts" });
  });

  it("counts granted evidence past its total in full, before and after another closure", () => {
    const budget = new ResearchBudgetOwner({ ...limits, evidenceItemsTotal: 2 }, () => 0);
    budget.open(null);
    const first = budget.allocate("w-1", "branch-1");
    if (!first.ok) throw new Error(first.dimension);

    budget.chargeEvidence(3);
    expect(budget.snapshot()).toMatchObject({ consumed: { evidenceItems: 3 }, closed: null });
    expect(budget.allocate("w-2", "branch-2").ok).toBe(true);
    budget.close("exhausted", "branchAttempts");
    budget.close("exhausted", "searches");
    budget.chargeEvidence(1);
    budget.settle(first.allocation, { modelRounds: 1, searches: 0, evidenceItems: 1 });
    expect(budget.snapshot().consumed.evidenceItems).toBe(5);
    expect(budget.snapshot().closed).toEqual({ reason: "exhausted", dimension: "branchAttempts" });
  });

  it("refuses a review round once the budget closed, however many rounds are left", () => {
    const exhausted = owner(10);
    exhausted.close("exhausted", "branchAttempts");
    expect(exhausted.spendReview()).toBe(false);
    expect(exhausted.snapshot().consumed.modelRounds).toBe(10);
  });

  it("consumes in full an allocation a dead turn left open", () => {
    const budget = new ResearchBudgetOwner(limits, () => 0);
    const allocation = {
      workId: "w-1",
      branchId: "branch-1",
      attempt: 1,
      modelRounds: 12,
      searches: 9,
    };
    const reclaimed = budget.open({ ...emptyBudgetState(), openAllocations: [allocation] });
    expect(reclaimed).toEqual([allocation]);
    expect(budget.snapshot()).toMatchObject({
      consumed: { modelRounds: 12, searches: 9 },
      openAllocations: [],
    });
  });

  it("reopens a stored time or evidence closure far past the old limits and keeps other closures", () => {
    const cases = [
      { closed: { reason: "time", dimension: null }, open: true },
      { closed: { reason: "exhausted", dimension: "evidenceItems" }, open: true },
      { closed: { reason: "exhausted", dimension: "searches" }, open: false },
      { closed: { reason: "user", dimension: "evidenceItems" }, open: false },
    ] as const;
    for (const { closed, open } of cases) {
      const base = emptyBudgetState();
      const consumed = { ...base.consumed, evidenceItems: 500 };
      const stored = { ...base, consumed, activeMs: 10 * limits.activeExecutionMs, closed };
      const budget = new ResearchBudgetOwner(limits, () => 0);
      const name = `${closed.reason} ${closed.dimension}`;
      budget.open(stored);
      expect(budget.snapshot().closed, name).toEqual(open ? null : closed);
      expect(budget.allocate("w-1", "branch-1").ok, name).toBe(open);
      expect(budget.spendFinalization(1), name).toBe(true);
      expect(presetFitsBudget(stored, "conservative"), name).toBe(open);
    }
  });

  it("can start works only while each still gets an attempt, a gathering round and a search share", () => {
    const can = (count: number, consumed: Partial<ResearchBudgetState["consumed"]>) => {
      const base = emptyBudgetState();
      const budget = new ResearchBudgetOwner({ ...limits, searchesTotal: 12 }, () => 0, 12);
      budget.open({ ...base, consumed: { ...base.consumed, ...consumed } });
      return [budget.canStartWork(count), budget.snapshot().closed];
    };
    expect([can(3, { searches: 10 }), can(2, { searches: 10 })]).toEqual([
      [false, null],
      [true, null],
    ]);
    expect([can(3, { branchAttempts: 7 })[0], can(3, { branchAttempts: 8 })[0]]).toEqual([
      true,
      false,
    ]);
    expect([can(3, { modelRounds: 21 })[0], can(3, { modelRounds: 22 })[0]]).toEqual([true, false]);

    const shared = new ResearchBudgetOwner({ ...limits, searchesTotal: 12 }, () => 0, 4);
    shared.open(null);
    expect([shared.canStartWork(4), shared.canStartWork(5)]).toEqual([true, false]);
    shared.allocate("w-1", "branch-1");
    expect([shared.canStartWork(3), shared.canStartWork(4)]).toEqual([true, false]);
    shared.close("exhausted", "searches");
    expect(shared.canStartWork(1)).toBe(false);
  });

  it("refuses a plan whose branch names a review round past the rounds of its preset", () => {
    const named = (reviewRound: number) =>
      validatePlan(
        researchPlan(
          [researchBranch(1), researchBranch(2, { origin: "review", reviewRound })],
          "balanced",
        ),
      );
    expect([named(2), named(3)]).toEqual([
      null,
      'Branch "Branch 2" names a review round its preset does not have.',
    ]);
  });

  it("shares the searches over the enabled branches of the plan", () => {
    const budget = new ResearchBudgetOwner(limits, () => 0, 2);
    budget.open(null);
    expect(budget.allocate("w-1", "branch-1")).toMatchObject({ allocation: { searches: 30 } });
  });
});

const reserve = { searches: 6, modelRounds: 12, steps: 2 };
const reservedLimits: ResearchLimits = { ...limits, searchesTotal: 20, modelRoundsTotal: 46 };

function reservedOwner(snapshot: ResearchBudgetState | null = null): ResearchBudgetOwner {
  const budget = new ResearchBudgetOwner(reservedLimits, () => 0, 2, reserve);
  budget.open(snapshot);
  return budget;
}

describe("research budget reserve", () => {
  it("keeps the unused reserve from planned attempts until it is released", () => {
    const budget = reservedOwner();
    const planned = (work: string) => budget.allocate(work, work);
    const paid = (work: string) => budget.allocate(work, work, work, true);
    const settle = (result: ReturnType<typeof planned>, modelRounds: number, searches: number) => {
      if (!result.ok) throw new Error(result.dimension);
      budget.settle(result.allocation, { modelRounds, searches, evidenceItems: 0 });
    };
    const first = planned("w-1");
    const second = planned("w-2");
    expect(first).toMatchObject({ allocation: { modelRounds: 12, searches: 7 } });
    expect(second).toMatchObject({ allocation: { modelRounds: 6, searches: 7 } });
    expect(planned("w-3")).toEqual({ ok: false, dimension: "reserved" });
    settle(first, 12, 7);
    settle(second, 6, 7);
    expect(planned("w-3")).toEqual({ ok: false, dimension: "plan-reserve" });
    expect(budget.snapshot().closed).toBeNull();
    const step = paid("r-1");
    expect(step).toMatchObject({ allocation: { modelRounds: 12, searches: 3, reserved: true } });
    settle(step, 5, 2);
    expect(budget.snapshot().reserveUsed).toEqual({ modelRounds: 5, searches: 2 });
    expect(planned("w-3")).toEqual({ ok: false, dimension: "plan-reserve" });
    budget.releaseReserve();
    const released = paid("w-3");
    expect(released).toMatchObject({ allocation: { modelRounds: 7, searches: 4 } });
    expect(released.ok && released.allocation.reserved).toBeUndefined();

    const base = emptyBudgetState();
    const spent = (modelRounds: number, searches: number, reserveSearches = 0) =>
      reservedOwner({
        ...base,
        consumed: { ...base.consumed, modelRounds, searches },
        reserveUsed: { modelRounds: 0, searches: reserveSearches },
      });
    const denied = { ok: false, dimension: "plan-reserve" };
    expect(spent(0, 14).allocate("w-1", "branch-1")).toEqual(denied);
    expect(spent(18, 0).allocate("w-1", "branch-1")).toEqual(denied);
    const fourLeft = { allocation: { searches: 4 } };
    expect(spent(0, 10).allocate("w-1", "branch-1")).toMatchObject(fourLeft);
    expect(spent(0, 14, 4).allocate("w-1", "branch-1")).toMatchObject(fourLeft);
    const paying = spent(0, 10);
    paying.allocate("r-1", "branch-1", "r-1", true);
    expect(paying.allocate("w-1", "branch-2")).toMatchObject(fourLeft);
    const held = reservedOwner();
    held.allocate("r-1", "branch-1", "r-1", true);
    expect(held.allocate("w-1", "branch-2")).toMatchObject({ allocation: { modelRounds: 12 } });
  });

  it("keeps back an attempt, its rounds and a planned search share for each held branch outside the unused reserve", () => {
    const base = emptyBudgetState();
    const spent = (consumed: Partial<ResearchBudgetState["consumed"]>) => ({
      ...base,
      consumed: { ...base.consumed, ...consumed },
    });
    const paying = (searches: number, reserveSearches: number) => ({
      ...spent({ searches }),
      reserveUsed: { modelRounds: 0, searches: reserveSearches },
    });
    const wide = (consumed: Partial<ResearchBudgetState["consumed"]>) => {
      const budget = new ResearchBudgetOwner({ ...limits, modelRoundsTotal: 52 }, () => 0);
      budget.open(spent(consumed));
      return budget;
    };
    const held = { ok: false, dimension: "held" };
    const rows = [
      [wide({ modelRounds: 12 }), false, 2, held],
      [wide({ modelRounds: 11 }), false, 2, { allocation: { modelRounds: 1, searches: 10 } }],
      [wide({ searches: 40 }), false, 2, held],
      [wide({ searches: 39 }), false, 2, { allocation: { modelRounds: 12, searches: 1 } }],
      [wide({ branchAttempts: 8 }), false, 2, held],
      [wide({ branchAttempts: 7 }), false, 2, { allocation: { modelRounds: 12, searches: 10 } }],
      [reservedOwner(), false, 1, { allocation: { modelRounds: 6, searches: 7 } }],
      [reservedOwner(spent({ modelRounds: 6 })), false, 1, held],
      [reservedOwner(paying(13, 6)), true, 1, held],
      [reservedOwner(paying(12, 6)), true, 1, { allocation: { searches: 1 } }],
      [reservedOwner(paying(13, 5)), true, 1, { allocation: { searches: 1 } }],
      [reservedOwner(spent({ modelRounds: 24 })), true, 1, { allocation: { modelRounds: 6 } }],
      [wide({ modelRounds: 36 }), false, 1, { ok: false, dimension: "modelRounds" }],
    ] as const;
    for (const [index, [budget, paid, owed, expected]] of rows.entries()) {
      const result = budget.allocate("w-1", "branch-1", "branch-1", paid, owed);
      expect(result, `row ${index}`).toMatchObject(expected);
      expect(budget.snapshot().closed === null, `row ${index}`).toBe(index < rows.length - 1);
    }
  });

  it("counts a dead reserved attempt and a review round as use of the reserve", () => {
    const base = emptyBudgetState();
    const budget = reservedOwner({
      ...base,
      consumed: { ...base.consumed, modelRounds: 21 },
      openAllocations: [
        {
          workId: "r-1",
          branchId: "branch-1",
          attempt: 1,
          modelRounds: 8,
          searches: 3,
          reserved: true,
        },
      ],
    });
    expect(budget.snapshot().reserveUsed).toEqual({ modelRounds: 8, searches: 3 });
    expect(budget.allocate("w-1", "branch-2")).toEqual({ ok: false, dimension: "plan-reserve" });
    expect(budget.spendReview()).toBe(true);
    expect(budget.spendReview()).toBe(false);
    expect(budget.snapshot()).toMatchObject({
      consumed: { modelRounds: 30 },
      reserveUsed: { modelRounds: 9, searches: 3 },
    });
  });
});

describe("research budget limits", () => {
  it("grows the shared totals per added branch and the attempts of plans that test hypotheses", () => {
    const branches = Array.from({ length: 11 }, (_, index) =>
      researchBranch(index + 1, { enabled: index !== 0 }),
    );
    const preset = presetLimits("balanced");
    expect(budgetLimits(researchPlan(branches.slice(0, 4), "conservative"))).toEqual({
      ...presetLimits("conservative"),
      childSessions: 3,
    });
    expect(budgetLimits(researchPlan(branches.slice(0, 7), "balanced"))).toEqual({
      ...preset,
      childSessions: 6,
      attemptsPerBranch: 3,
      attemptsTotal: 11,
    });
    expect(budgetLimits(researchPlan(branches.slice(0, 11), "balanced"))).toEqual({
      ...preset,
      childSessions: 10,
      attemptsPerBranch: 3,
      attemptsTotal: 18,
      modelRoundsTotal: 267,
      searchesTotal: 100,
      evidenceItemsTotal: 200,
      activeExecutionMs: 50 * 60_000,
    });
    const added = [8, 9].map((index) => researchBranch(index, { origin: "review" }));
    expect(budgetLimits(researchPlan([...branches.slice(1, 7), ...added], "balanced"))).toEqual({
      ...preset,
      childSessions: 8,
      attemptsPerBranch: 3,
      attemptsTotal: 17,
    });
  });
});

describe("whether a preset fits the spent budget", () => {
  it("accepts a research with no budget and refuses a closed one", () => {
    expect(presetFitsBudget(null, "conservative")).toBe(true);
    expect(
      presetFitsBudget(
        {
          ...emptyBudgetState(),
          closed: { reason: "exhausted", dimension: "searches" },
        },
        "thorough",
      ),
    ).toBe(false);
  });

  it("uses the unexpanded hypothesis-adjusted total attempt cap", () => {
    const base = emptyBudgetState();
    const cap = budgetLimits({ limits: presetLimits("balanced"), branches: [] }).attemptsTotal;
    const fits = (branchAttempts: number) =>
      presetFitsBudget(
        {
          ...base,
          consumed: { ...base.consumed, branchAttempts },
        },
        "balanced",
      );
    expect(fits(cap)).toBe(true);
    expect(fits(cap + 1)).toBe(false);
  });

  it("checks every branch at the per-branch attempt cap", () => {
    const base = emptyBudgetState();
    const fits = (count: number) =>
      presetFitsBudget(
        {
          ...base,
          attemptsByBranch: { "branch-1": 1, "branch-2": count },
        },
        "balanced",
      );
    expect(fits(3)).toBe(true);
    expect(fits(4)).toBe(false);
  });

  it("counts open allocations against both the round and search ceilings", () => {
    const base = emptyBudgetState();
    const limits = presetLimits("conservative");
    const fits = (modelRounds: number, searches: number) =>
      presetFitsBudget(
        {
          ...base,
          consumed: { ...base.consumed, modelRounds, searches },
          openAllocations: [
            { workId: "work-1", branchId: "branch-1", attempt: 1, modelRounds: 6, searches: 5 },
            { workId: "work-2", branchId: "branch-2", attempt: 1, modelRounds: 6, searches: 4 },
          ],
        },
        "conservative",
      );
    expect(fits(limits.modelRoundsTotal - 12, limits.searchesTotal - 9)).toBe(true);
    expect(fits(limits.modelRoundsTotal - 11, limits.searchesTotal - 9)).toBe(false);
    expect(fits(limits.modelRoundsTotal - 12, limits.searchesTotal - 8)).toBe(false);
  });
});
