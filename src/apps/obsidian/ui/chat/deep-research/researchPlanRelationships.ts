import type { ResearchBranch, ResearchPlan } from "@core/research/deepResearch";

export interface NumberedBranch {
  readonly branch: ResearchBranch;
  readonly number: number;
}

export type PlanBranches = ReadonlyMap<string, NumberedBranch>;

/** Indexes branches by their saved display numbers. */
export function numberedPlanBranches(plan: ResearchPlan): PlanBranches {
  return new Map(
    plan.branches.map((branch, index) => [branch.branchId, { branch, number: index + 1 }]),
  );
}

/** Lists the visible incoming and outgoing links of a branch. */
export function planBranchLinks(branch: ResearchBranch, branches: PlanBranches) {
  const receives = new Set(branch.handoffFrom);
  const resolve = (ids: Iterable<string>) => [...ids].flatMap((id) => branches.get(id) ?? []);
  const dependants = [...branches.values()].filter(
    (item) => item.branch.enabled && item.branch.dependsOn.includes(branch.branchId),
  );
  return {
    receives: resolve(receives),
    waitsFor: resolve([...new Set(branch.dependsOn)].filter((id) => !receives.has(id))),
    passesTo: dependants.filter((item) => item.branch.handoffFrom?.includes(branch.branchId)),
    waitedBy: dependants.filter((item) => !item.branch.handoffFrom?.includes(branch.branchId)),
  };
}

/** Formats linked branch numbers in the order in which they appear in the plan. */
export function planBranchNumbers(branches: readonly NumberedBranch[]): string {
  return branches.map(({ number }) => number).join(", ");
}
