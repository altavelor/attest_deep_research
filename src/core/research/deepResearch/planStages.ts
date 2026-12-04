import type { ResearchPlan } from "./types";

export interface StageNode {
  branchId: string;
  dependsOn: readonly string[];
}

export interface PlanStage<Node extends StageNode> {
  level: number;
  nodes: readonly Node[];
  after: readonly string[];
}

/** Returns zero for roots and one more than the highest predecessor for each node in a valid graph. */
export function stageLevels(nodes: readonly StageNode[]): ReadonlyMap<string, number> {
  const byId = new Map(nodes.map((node) => [node.branchId, node]));
  const levels = new Map<string, number>();
  const levelOf = (branchId: string): number => {
    const known = levels.get(branchId);
    if (known !== undefined) return known;
    const level = Math.max(-1, ...(byId.get(branchId)?.dependsOn ?? []).map(levelOf)) + 1;
    levels.set(branchId, level);
    return level;
  };
  for (const node of nodes) levelOf(node.branchId);
  return levels;
}

/** Returns the dependency level of every branch of a validated plan. */
export function branchLevels(plan: ResearchPlan): ReadonlyMap<string, number> {
  return stageLevels(plan.branches);
}

/** Groups nodes by increasing level and lists each stage's enabled nodes' predecessors in input order. */
export function planStages<Node extends StageNode & { enabled: boolean }>(
  nodes: readonly Node[],
): readonly PlanStage<Node>[] {
  const levels = stageLevels(nodes);
  const byLevel = new Map<number, Node[]>();
  for (const node of nodes) {
    const level = levels.get(node.branchId)!;
    const group = byLevel.get(level) ?? [];
    group.push(node);
    byLevel.set(level, group);
  }

  const ids = nodes.map((node) => node.branchId);
  return [...byLevel]
    .sort(([left], [right]) => left - right)
    .map(([level, group]) => {
      const predecessors = new Set(
        group.filter((node) => node.enabled).flatMap((node) => node.dependsOn),
      );
      return { level, nodes: group, after: ids.filter((id) => predecessors.has(id)) };
    });
}

/** Returns why a saved item cannot be used as a source, including cycles through disabled items. */
export function sourceBlocker(
  nodes: readonly (StageNode & { enabled: boolean })[],
  branchId: string,
  sourceId: string,
): "cycle" | "disabled" | null {
  const byId = new Map(nodes.map((node) => [node.branchId, node]));
  const reached = new Set([sourceId]);
  for (const id of reached) {
    if (id === branchId) return "cycle";
    for (const predecessor of byId.get(id)?.dependsOn ?? []) reached.add(predecessor);
  }
  return byId.get(branchId)?.enabled && byId.get(sourceId)?.enabled === false ? "disabled" : null;
}

/** Stably sorts nodes by stage, preserving their order within each stage. */
export function orderByStage<Node extends StageNode>(nodes: readonly Node[]): readonly Node[] {
  const levels = stageLevels(nodes);
  return [...nodes].sort((left, right) => levels.get(left.branchId)! - levels.get(right.branchId)!);
}

/** Moves the node to a zero-based position in its stage, leaving other stages in their original slots. */
export function moveWithinStage<Node extends StageNode>(
  order: readonly Node[],
  branchId: string,
  position: number,
): readonly Node[] {
  const levels = stageLevels(order);
  const level = levels.get(branchId);
  if (level === undefined || Number.isNaN(position)) return order;
  const slots = order.flatMap((node, index) =>
    levels.get(node.branchId) === level ? [index] : [],
  );
  const from = slots.findIndex((index) => order[index]!.branchId === branchId);
  const to = Math.max(0, Math.min(slots.length - 1, Math.trunc(position)));
  if (from < 0 || from === to) return order;

  const stage = slots.map((index) => order[index]!);
  const [moved] = stage.splice(from, 1);
  stage.splice(to, 0, moved!);
  const reordered = [...order];
  slots.forEach((slot, index) => {
    reordered[slot] = stage[index]!;
  });
  return reordered;
}
