import type { ResearchBranch } from "@core/research/deepResearch";

export type PlanBranchNode = Pick<
  ResearchBranch,
  | "branchId"
  | "title"
  | "priority"
  | "enabled"
  | "origin"
  | "reviewRound"
  | "dependsOn"
  | "handoffFrom"
>;

export interface NumberedBranch<Branch extends PlanBranchNode = ResearchBranch> {
  readonly branch: Branch;
  readonly number: number;
}

export type PlanBranches<Branch extends PlanBranchNode = ResearchBranch> = ReadonlyMap<
  string,
  NumberedBranch<Branch>
>;

/** Indexes branches by their saved display numbers. */
export function numberedPlanBranches<Branch extends PlanBranchNode>(plan: {
  branches: readonly Branch[];
}): PlanBranches<Branch> {
  return new Map(
    plan.branches.map((branch, index) => [branch.branchId, { branch, number: index + 1 }]),
  );
}

/** Lists the visible incoming and outgoing links of a branch. */
export function planBranchLinks<Branch extends PlanBranchNode>(
  branch: Branch,
  branches: PlanBranches<Branch>,
) {
  const receives = new Set(branch.handoffFrom);
  const resolve = (ids: Iterable<string>) => [...ids].flatMap((id) => branches.get(id) ?? []);
  const dependants = [...branches.values()].filter((item) =>
    item.branch.dependsOn.includes(branch.branchId),
  );
  return {
    receives: resolve(receives),
    waitsFor: resolve([...new Set(branch.dependsOn)].filter((id) => !receives.has(id))),
    passesTo: dependants.filter((item) => item.branch.handoffFrom?.includes(branch.branchId)),
    waitedBy: dependants.filter((item) => !item.branch.handoffFrom?.includes(branch.branchId)),
  };
}

/** Formats linked branch numbers in the order in which they appear in the plan. */
export function planBranchNumbers(branches: readonly Pick<NumberedBranch, "number">[]): string {
  return branches.map(({ number }) => number).join(", ");
}
