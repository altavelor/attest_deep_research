import { planStages, type ResearchBranch, type ResearchPlan } from "@core/research/deepResearch";

const PADDING = 12;
const NODE_WIDTH = 184;
const NODE_HEIGHT = 56;
const ROW_GAP = 16;
const COLUMN_GAP = 56;
const LANE_CLEARANCE = 8;
const LANE_GAP = 10;

interface NodeBox {
  branch: ResearchBranch;
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MapEdge {
  from: string;
  to: string;
  kind: "handoff" | "wait";
  path: string;
}

interface PlanMapLayout {
  width: number;
  height: number;
  nodes: readonly NodeBox[];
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

/** Lays out the nodes and connections of a validated plan in dependency order. */
export function layoutPlanMap(plan: ResearchPlan, direction: "ltr" | "rtl"): PlanMapLayout {
  const stages = planStages(plan.branches);
  const stageById = new Map(
    stages.flatMap(({ level, nodes }) => nodes.map(({ branchId }) => [branchId, level] as const)),
  );
  const links: Link[] = plan.branches.flatMap((branch) =>
    [...new Set(branch.dependsOn)].map((from) => ({
      from,
      to: branch.branchId,
      kind: branch.handoffFrom?.includes(from) ? "handoff" : "wait",
      fromStage: stageById.get(from)!,
      toStage: stageById.get(branch.branchId)!,
    })),
  );
  const columns = stages.map(({ level, nodes }) => ({
    nodes,
    x: PADDING + level * (NODE_WIDTH + COLUMN_GAP),
    nodeHeight: nodes.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP,
    crossing: links.filter((link) => link.fromStage < level && level < link.toStage),
  }));
  const width = 2 * PADDING + Math.max(0, columns.length * (NODE_WIDTH + COLUMN_GAP) - COLUMN_GAP);
  const height =
    2 * PADDING +
    Math.max(
      0,
      ...columns.map(
        ({ nodeHeight, crossing }) =>
          nodeHeight + (crossing.length ? 2 * LANE_CLEARANCE + crossing.length * LANE_GAP : 0),
      ),
    );
  const numbers = new Map(plan.branches.map(({ branchId }, index) => [branchId, index + 1]));
  const boxes = columns.flatMap(({ x, nodeHeight, nodes }) =>
    nodes.map((branch, index) => ({
      branch,
      number: numbers.get(branch.branchId)!,
      x,
      y: (height - nodeHeight) / 2 + index * (NODE_HEIGHT + ROW_GAP),
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
  );
  const byId = new Map(boxes.map((box) => [box.branch.branchId, box]));
  const routes = new Map(
    links.map((link) => {
      const source = byId.get(link.from)!;
      const target = byId.get(link.to)!;
      const route: Route = {
        link,
        from: { x: source.x + NODE_WIDTH, y: source.y + NODE_HEIGHT / 2 },
        to: { x: target.x, y: target.y + NODE_HEIGHT / 2 },
        lanes: [],
      };
      return [link, route];
    }),
  );
  for (const { crossing, nodeHeight, x } of columns) {
    if (crossing.length === 0) continue;
    const available = freeLanes(height, nodeHeight);
    for (const link of crossing) {
      const route = routes.get(link)!;
      const ratio = (x + NODE_WIDTH / 2 - route.from.x) / (route.to.x - route.from.x);
      const idealY = route.from.y + ratio * (route.to.y - route.from.y);
      const nearest = available.reduce(
        (best, lane, index) =>
          Math.abs(lane - idealY) < Math.abs(available[best]! - idealY) ? index : best,
        0,
      );
      route.lanes.push({ x, y: available.splice(nearest, 1)[0]! });
    }
  }
  const routed = [...routes.values()];
  for (const box of boxes) {
    const id = box.branch.branchId;
    spreadPorts(
      box,
      routed.filter(({ link }) => link.from === id),
      "from",
    );
    spreadPorts(
      box,
      routed.filter(({ link }) => link.to === id),
      "to",
    );
  }

  const xFor = (x: number): number => (direction === "rtl" ? width - x : x);
  return {
    width,
    height,
    nodes: boxes.map((box) => ({ ...box, x: Math.min(xFor(box.x), xFor(box.x + box.width)) })),
    edges: routed.map(({ link: { from, to, kind }, ...route }) => ({
      from,
      to,
      kind,
      path: routePath(route, xFor),
    })),
  };
}

function freeLanes(height: number, nodeHeight: number): number[] {
  const top = (height - nodeHeight) / 2;
  const bottom = top + nodeHeight;
  const slots: number[] = [];
  for (let offset = LANE_CLEARANCE; top - offset >= PADDING; offset += LANE_GAP) {
    slots.push(top - offset, bottom + offset);
  }
  for (let y = top + NODE_HEIGHT + ROW_GAP / 2; y < bottom; y += NODE_HEIGHT + ROW_GAP) {
    slots.push(y);
  }
  return slots;
}

function spreadPorts(box: NodeBox, routes: Route[], end: "from" | "to"): void {
  const neighbor = (route: Route): Point =>
    end === "from" ? (route.lanes[0] ?? route.to) : (route.lanes.at(-1) ?? route.from);
  routes.sort((left, right) => neighbor(left).y - neighbor(right).y);
  const spacing = NODE_HEIGHT / (routes.length + 1);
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
