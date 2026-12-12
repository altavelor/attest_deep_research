import { planStages } from "@core/research/deepResearch";
import { finalNodes, type FinalNode } from "./researchPlanFinalNodes";
import type { PlanFlow } from "./researchPlanFlow";
import {
  COLUMN_GAP,
  FINAL_WIDTH,
  LANE_CLEARANCE,
  LANE_GAP,
  NODE_HEIGHT,
  NODE_WIDTH,
  PADDING,
  ROW_GAP,
  TOP,
  WAIT_MARKER_OFFSET,
  type Link,
  type MapEdge,
  type MapNodeBox,
  type Route,
} from "./researchPlanMapGeometry";
import { freeLanes, orderReportLanes, routePath, spreadPorts } from "./researchPlanMapRouting";
import {
  isFixBranch,
  tailColumns,
  tailLinks,
  tailMemberIds,
  type TailColumn,
} from "./researchPlanMapTail";
import type { PlanBranchNode } from "./researchPlanRelationships";

export { FINAL_NODE_IDS, reviewNodeId } from "./researchPlanFinalNodes";
export type { MapNodeBox } from "./researchPlanMapGeometry";

interface BranchBox extends MapNodeBox {
  branch: PlanBranchNode;
  number: number;
}

interface FinalBox extends MapNodeBox, FinalNode {
  order: number;
}

interface PlanMapLayout {
  width: number;
  height: number;
  columns: readonly { level: number; x: number }[];
  fixColumns: readonly { round: number; x: number; order: number }[];
  nodes: readonly BranchBox[];
  finals: readonly FinalBox[];
  gates: readonly { level: number; x: number; top: number; bottom: number }[];
  edges: readonly MapEdge[];
}

interface Column {
  nodes: readonly PlanBranchNode[];
  x: number;
  nodeHeight: number;
  crossing: readonly Link[];
}

/**
 * Lays out the gather columns, their review gates and the tail of the report: the report, then each
 * review round followed by the column of its fix branches. Edges that skip a column are routed
 * through its free lanes, and every box is mirrored for a right-to-left map.
 */
export function layoutPlanMap(
  plan: { branches: readonly PlanBranchNode[] },
  direction: "ltr" | "rtl",
  flow: Pick<PlanFlow, "hypothesisCycles" | "reviewRounds" | "checkpoints">,
  completed?: ReadonlySet<string>,
): PlanMapLayout {
  const { checkpoints } = flow;
  const fixes = plan.branches.filter((branch) => isFixBranch(branch, flow.reviewRounds));
  const gathered = plan.branches.filter((branch) => !fixes.includes(branch));
  const stages = planStages(gathered);
  const stageById = new Map(
    stages.flatMap(({ level, nodes }) => nodes.map(({ branchId }) => [branchId, level] as const)),
  );
  const reporting = gathered.filter(
    (branch) => branch.enabled && (completed?.has(branch.branchId) ?? true),
  );
  const tail = tailColumns(finalNodes(flow), fixes);
  const links = [
    ...planLinks(
      gathered,
      reporting,
      stageById,
      stages.length,
      tailMemberIds(tail[0]!)[0]!,
      completed,
    ),
    ...tailLinks(tail, stages.length),
  ];
  const crossingOf = (stage: number): Link[] =>
    links.filter((link) => link.fromStage < stage && stage < link.toStage);
  const heightOf = (nodes: readonly unknown[]): number =>
    nodes.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP;
  const columns = stages.map(({ level, nodes }): Column => ({
    nodes,
    x: PADDING + level * (NODE_WIDTH + COLUMN_GAP),
    nodeHeight: heightOf(nodes),
    crossing: crossingOf(level),
  }));
  const placed = placeTail(tail, PADDING + stages.length * (NODE_WIDTH + COLUMN_GAP));
  const fixColumns = placed.flatMap(({ column, x }, index) =>
    column.kind === "fix"
      ? [
          {
            nodes: column.branches,
            x,
            nodeHeight: heightOf(column.branches),
            crossing: crossingOf(stages.length + index),
          },
        ]
      : [],
  );
  const areaHeight = Math.max(
    FINAL_WIDTH,
    6 * (reporting.length + 1),
    ...[...columns, ...fixColumns].map(
      ({ nodeHeight, crossing }) =>
        nodeHeight + (crossing.length ? 2 * LANE_CLEARANCE + crossing.length * LANE_GAP : 0),
    ),
  );
  const last = placed.at(-1)!;
  const width = last.x + widthOf(last.column) + PADDING;
  const height = TOP + areaHeight + PADDING;
  const finals = placed.flatMap(({ column, x }, order) =>
    column.kind === "final"
      ? [{ ...column.node, order, x, y: TOP, width: FINAL_WIDTH, height: areaHeight }]
      : [],
  );
  const numbers = new Map(plan.branches.map(({ branchId }, index) => [branchId, index + 1]));
  const boxes = [...columns, ...fixColumns].flatMap(({ x, nodeHeight, nodes }) =>
    nodes.map((branch, index) => ({
      branch,
      number: numbers.get(branch.branchId)!,
      x,
      y: TOP + (areaHeight - nodeHeight) / 2 + index * (NODE_HEIGHT + ROW_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
  );
  const byId = new Map<string, MapNodeBox>();
  for (const box of boxes) byId.set(box.branch.branchId, box);
  for (const box of finals) byId.set(box.id, box);
  const routes = links.map((link): Route => {
    const source = byId.get(link.from)!;
    const target = byId.get(link.to)!;
    const sourceY = source.y + source.height / 2;
    return {
      link,
      from: { x: source.x + source.width, y: sourceY },
      to: {
        x: target.x,
        y: link.kind === "report" ? sourceY : target.y + target.height / 2,
      },
      lanes: [],
    };
  });
  const byLink = new Map(routes.map((route) => [route.link, route]));
  for (const { crossing, nodeHeight, x } of [...columns, ...fixColumns]) {
    const available = freeLanes(areaHeight, nodeHeight);
    const crossingRoutes = crossing.map((link) => byLink.get(link)!);
    for (const route of crossingRoutes) {
      const previous = route.lanes.at(-1) ?? route.from;
      const stride = route.lanes.length ? NODE_WIDTH : 0;
      const ratio = (x - previous.x - stride) / (route.to.x - previous.x - stride);
      const idealY = previous.y + ratio * (route.to.y - previous.y);
      const nearest = available.reduce(
        (best, lane, index) =>
          Math.abs(lane - idealY) < Math.abs(available[best]! - idealY) ? index : best,
        0,
      );
      route.lanes.push({ x, y: available.splice(nearest, 1)[0]! });
    }
    orderReportLanes(crossingRoutes);
  }
  const ported: readonly { id: string; box: MapNodeBox }[] = [
    ...boxes.map((box) => ({ id: box.branch.branchId, box })),
    ...finals.map((box) => ({ id: box.id, box })),
  ];
  for (const end of ["from", "to"] as const) {
    for (const { id, box } of ported) {
      spreadPorts(
        box,
        routes.filter(({ link }) => link[end] === id),
        end,
      );
    }
  }

  const xFor = (x: number): number => (direction === "rtl" ? width - x : x);
  const boxX = ({ x, width }: MapNodeBox): number => Math.min(xFor(x), xFor(x + width));
  const mirrored = (x: number): number => Math.min(xFor(x), xFor(x + NODE_WIDTH));
  return {
    width,
    height,
    columns: columns.map(({ x }, index) => ({ level: stages[index]!.level, x: mirrored(x) })),
    fixColumns: placed.flatMap(({ column, x }, order) =>
      column.kind === "fix" ? [{ round: column.round, order, x: mirrored(x) }] : [],
    ),
    nodes: boxes.map((box) => ({ ...box, x: boxX(box) })),
    finals: finals.map((box) => ({ ...box, x: boxX(box) })),
    gates: columns.flatMap(({ x }, index) => {
      const { level } = stages[index]!;
      return checkpoints.includes(level)
        ? [{ level, x: xFor(x + NODE_WIDTH + COLUMN_GAP / 2), top: TOP, bottom: TOP + areaHeight }]
        : [];
    }),
    edges: routes.map(({ link: { from, to, kind }, ...route }) => {
      const endpoint = { ...route.to };
      if (kind === "wait") endpoint.x -= WAIT_MARKER_OFFSET;
      return {
        from,
        to,
        kind,
        path: routePath({ ...route, to: endpoint }, xFor),
        end: { x: xFor(endpoint.x), y: endpoint.y },
      };
    }),
  };
}

function widthOf(column: TailColumn): number {
  return column.kind === "final" ? FINAL_WIDTH : NODE_WIDTH;
}

function placeTail(
  tail: readonly TailColumn[],
  start: number,
): { column: TailColumn; x: number }[] {
  let x = start;
  return tail.map((column) => {
    const placed = { column, x };
    x += widthOf(column) + COLUMN_GAP;
    return placed;
  });
}

function planLinks(
  branches: readonly PlanBranchNode[],
  reporting: readonly PlanBranchNode[],
  stageById: ReadonlyMap<string, number>,
  finalStage: number,
  firstFinalId: string,
  completed: ReadonlySet<string> | undefined,
): Link[] {
  const links = branches.flatMap((branch) =>
    [...new Set(branch.dependsOn)].flatMap((from): Link[] => {
      const handoff = branch.handoffFrom?.includes(from);
      if (!stageById.has(from) || (handoff && completed && !completed.has(from))) return [];
      return [
        {
          from,
          to: branch.branchId,
          kind: handoff ? "handoff" : "wait",
          fromStage: stageById.get(from)!,
          toStage: stageById.get(branch.branchId)!,
        },
      ];
    }),
  );
  for (const { branchId } of reporting) {
    links.push({
      from: branchId,
      to: firstFinalId,
      kind: "report",
      fromStage: stageById.get(branchId)!,
      toStage: finalStage,
    });
  }
  return links;
}
