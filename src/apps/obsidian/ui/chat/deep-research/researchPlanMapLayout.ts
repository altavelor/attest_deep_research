import { planStages } from "@core/research/deepResearch";
import type { PlanFinalStage, PlanFlow } from "./researchPlanFlow";
import type { PlanBranchNode } from "./researchPlanRelationships";

const PADDING = 12;
const HEADING_HEIGHT = 28;
const TOP = PADDING + HEADING_HEIGHT;
const NODE_WIDTH = 220;
const NODE_HEIGHT = 72;
const FINAL_WIDTH = 120;
const ROW_GAP = 16;
const COLUMN_GAP = 64;
const LANE_CLEARANCE = 8;
const LANE_GAP = 10;
const WAIT_MARKER_OFFSET = 4;

export const FINAL_NODE_IDS = {
  hypotheses: ":hypotheses",
  review: ":review",
  writing: ":writing",
} as const;

export interface MapNodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BranchBox extends MapNodeBox {
  branch: PlanBranchNode;
  number: number;
}

interface FinalBox extends MapNodeBox {
  stage: PlanFinalStage;
}

interface MapEdge {
  from: string;
  to: string;
  kind: "handoff" | "wait" | "report" | "final";
  path: string;
  end: Point;
}

interface PlanMapLayout {
  width: number;
  height: number;
  columns: readonly { level: number; x: number }[];
  nodes: readonly BranchBox[];
  finals: readonly FinalBox[];
  gates: readonly { level: number; x: number; top: number; bottom: number }[];
  edges: readonly MapEdge[];
}

interface Link {
  from: string;
  to: string;
  kind: MapEdge["kind"];
  fromStage: number;
  toStage: number;
}

interface Point {
  x: number;
  y: number;
}

interface Route {
  link: Link;
  from: Point;
  to: Point;
  lanes: Point[];
}

/** Lays out branches, review gates and final stages, routing skipped columns through their free lanes. */
export function layoutPlanMap(
  plan: { branches: readonly PlanBranchNode[] },
  direction: "ltr" | "rtl",
  {
    hypothesisCycles,
    reviewRounds,
    checkpoints,
  }: Pick<PlanFlow, "hypothesisCycles" | "reviewRounds" | "checkpoints">,
  completed?: ReadonlySet<string>,
): PlanMapLayout {
  const stages = planStages(plan.branches);
  const stageById = new Map(
    stages.flatMap(({ level, nodes }) => nodes.map(({ branchId }) => [branchId, level] as const)),
  );
  const reporting = plan.branches.filter(
    (branch) => branch.enabled && (completed?.has(branch.branchId) ?? true),
  );
  const finalStages: readonly PlanFinalStage[] = [
    ...(hypothesisCycles === null ? [] : (["hypotheses"] as const)),
    ...(reviewRounds === null ? [] : (["review"] as const)),
    "writing",
  ];
  const firstFinalId = FINAL_NODE_IDS[finalStages[0]!];
  const links = planLinks(
    plan.branches,
    reporting,
    stageById,
    stages.length,
    firstFinalId,
    completed,
  );
  for (const [index, next] of finalStages.slice(1).entries()) {
    links.push({
      from: FINAL_NODE_IDS[finalStages[index]!],
      to: FINAL_NODE_IDS[next],
      kind: "final",
      fromStage: stages.length + index,
      toStage: stages.length + index + 1,
    });
  }
  const columns = stages.map(({ level, nodes }) => ({
    level,
    nodes,
    x: PADDING + level * (NODE_WIDTH + COLUMN_GAP),
    nodeHeight: nodes.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP,
    crossing: links.filter((link) => link.fromStage < level && level < link.toStage),
  }));
  const finalX = PADDING + stages.length * (NODE_WIDTH + COLUMN_GAP);
  const width =
    finalX + finalStages.length * FINAL_WIDTH + (finalStages.length - 1) * COLUMN_GAP + PADDING;
  const areaHeight = Math.max(
    FINAL_WIDTH,
    6 * (reporting.length + 1),
    ...columns.map(
      ({ nodeHeight, crossing }) =>
        nodeHeight + (crossing.length ? 2 * LANE_CLEARANCE + crossing.length * LANE_GAP : 0),
    ),
  );
  const height = TOP + areaHeight + PADDING;
  const finals = finalStages.map((stage, index) => ({
    stage,
    x: finalX + index * (FINAL_WIDTH + COLUMN_GAP),
    y: TOP,
    width: FINAL_WIDTH,
    height: areaHeight,
  }));
  const numbers = new Map(plan.branches.map(({ branchId }, index) => [branchId, index + 1]));
  const boxes = columns.flatMap(({ x, nodeHeight, nodes }) =>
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
  for (const box of finals) byId.set(FINAL_NODE_IDS[box.stage], box);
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
  for (const { crossing, nodeHeight, x } of columns) {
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
  for (const box of boxes) {
    const id = box.branch.branchId;
    spreadPorts(
      box,
      routes.filter(({ link }) => link.from === id),
      "from",
    );
  }
  for (const box of boxes) {
    spreadPorts(
      box,
      routes.filter(({ link }) => link.to === box.branch.branchId),
      "to",
    );
  }
  spreadPorts(
    finals[0]!,
    routes.filter(({ link }) => link.to === firstFinalId),
    "to",
  );

  const xFor = (x: number): number => (direction === "rtl" ? width - x : x);
  const boxX = ({ x, width }: MapNodeBox): number => Math.min(xFor(x), xFor(x + width));
  return {
    width,
    height,
    columns: columns.map(({ level, x }) => ({
      level,
      x: Math.min(xFor(x), xFor(x + NODE_WIDTH)),
    })),
    nodes: boxes.map((box) => ({ ...box, x: boxX(box) })),
    finals: finals.map((box) => ({ ...box, x: boxX(box) })),
    gates: columns.flatMap(({ level, x }) =>
      checkpoints.includes(level)
        ? [{ level, x: xFor(x + NODE_WIDTH + COLUMN_GAP / 2), top: TOP, bottom: TOP + areaHeight }]
        : [],
    ),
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

/** Keeps report edges in the order in which they leave the preceding column. */
function orderReportLanes(routes: readonly Route[]): void {
  const reports = routes.filter(({ link }) => link.kind === "report");
  const lanes = reports.map((route) => route.lanes.at(-1)!.y).sort((a, b) => a - b);
  const departureY = (route: Route): number => (route.lanes.at(-2) ?? route.from).y;
  reports.sort((left, right) => departureY(left) - departureY(right));
  reports.forEach((route, index) => {
    route.lanes.at(-1)!.y = lanes[index]!;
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
      if (handoff && completed && !completed.has(from)) return [];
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

function freeLanes(areaHeight: number, nodeHeight: number): number[] {
  const top = TOP + (areaHeight - nodeHeight) / 2;
  const bottom = top + nodeHeight;
  const slots: number[] = [];
  for (let offset = LANE_CLEARANCE; top - offset >= TOP; offset += LANE_GAP) {
    slots.push(top - offset, bottom + offset);
  }
  for (let y = top + NODE_HEIGHT + ROW_GAP / 2; y < bottom; y += NODE_HEIGHT + ROW_GAP) {
    slots.push(y);
  }
  return slots;
}

function spreadPorts(box: MapNodeBox, routes: Route[], end: "from" | "to"): void {
  const neighbor = (route: Route): Point =>
    end === "from" ? (route.lanes[0] ?? route.to) : (route.lanes.at(-1) ?? route.from);
  routes.sort((left, right) => neighbor(left).y - neighbor(right).y);
  const spacing = box.height / (routes.length + 1);
  routes.forEach((route, index) => {
    route[end].y = Math.round(box.y + spacing * (index + 1));
  });
}

function routePath({ from, to, lanes }: Omit<Route, "link">, xFor: (x: number) => number): string {
  const curve = (start: Point, end: Point): string => {
    const middle = xFor((start.x + end.x) / 2);
    return `C ${middle} ${start.y} ${middle} ${end.y} ${xFor(end.x)} ${end.y}`;
  };
  let path = `M ${xFor(from.x)} ${from.y}`;
  let previous = from;
  for (const lane of lanes) {
    const exit = { x: lane.x + NODE_WIDTH, y: lane.y };
    path += `${curve(previous, lane)}H ${xFor(exit.x)}`;
    previous = exit;
  }
  return path + curve(previous, to);
}
