import type { FinalNode } from "./researchPlanFinalNodes";
import type { Link } from "./researchPlanMapGeometry";
import type { PlanBranchNode } from "./researchPlanRelationships";

export type TailColumn =
  | { kind: "final"; node: FinalNode }
  | { kind: "fix"; round: number; branches: readonly PlanBranchNode[] };

/** Tells whether a branch was added by a review round that the map draws as its own stage. */
export function isFixBranch(branch: PlanBranchNode, rounds: number | null): boolean {
  const round = branch.reviewRound;
  return round !== undefined && rounds !== null && round >= 1 && round <= rounds;
}

/** Places the fix branches of each review round in a column right after that round's node. */
export function tailColumns(
  finals: readonly FinalNode[],
  fixes: readonly PlanBranchNode[],
): TailColumn[] {
  return finals.flatMap((node): TailColumn[] => {
    const column: TailColumn = { kind: "final", node };
    const branches = fixes.filter(({ reviewRound }) => reviewRound === node.round);
    return branches.length > 0 && node.round !== undefined
      ? [column, { kind: "fix", round: node.round, branches }]
      : [column];
  });
}

export function tailMemberIds(column: TailColumn): string[] {
  return column.kind === "final"
    ? [column.node.id]
    : column.branches.map(({ branchId }) => branchId);
}

/** Links every member of a tail column to every member of the next one. */
export function tailLinks(columns: readonly TailColumn[], firstStage: number): Link[] {
  return columns.slice(1).flatMap((next, index) =>
    tailMemberIds(columns[index]!).flatMap((from) =>
      tailMemberIds(next).map((to): Link => ({
        from,
        to,
        kind: "final",
        fromStage: firstStage + index,
        toStage: firstStage + index + 1,
      })),
    ),
  );
}
