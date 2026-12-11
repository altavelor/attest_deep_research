import {
  LANE_CLEARANCE,
  LANE_GAP,
  NODE_HEIGHT,
  NODE_WIDTH,
  ROW_GAP,
  TOP,
  type MapNodeBox,
  type Point,
  type Route,
} from "./researchPlanMapGeometry";

/** Keeps report edges in the order in which they leave the preceding column. */
export function orderReportLanes(routes: readonly Route[]): void {
  const reports = routes.filter(({ link }) => link.kind === "report");
  const lanes = reports.map((route) => route.lanes.at(-1)!.y).sort((a, b) => a - b);
  const departureY = (route: Route): number => (route.lanes.at(-2) ?? route.from).y;
  reports.sort((left, right) => departureY(left) - departureY(right));
  reports.forEach((route, index) => {
    route.lanes.at(-1)!.y = lanes[index]!;
  });
}

export function freeLanes(areaHeight: number, nodeHeight: number): number[] {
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

export function spreadPorts(box: MapNodeBox, routes: Route[], end: "from" | "to"): void {
  const neighbor = (route: Route): Point =>
    end === "from" ? (route.lanes[0] ?? route.to) : (route.lanes.at(-1) ?? route.from);
  routes.sort((left, right) => neighbor(left).y - neighbor(right).y);
  const spacing = box.height / (routes.length + 1);
  routes.forEach((route, index) => {
    route[end].y = Math.round(box.y + spacing * (index + 1));
  });
}

export function routePath(
  { from, to, lanes }: Omit<Route, "link">,
  xFor: (x: number) => number,
): string {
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
