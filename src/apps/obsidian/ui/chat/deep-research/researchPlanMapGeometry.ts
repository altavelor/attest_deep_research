export const PADDING = 12;
export const HEADING_HEIGHT = 28;
export const TOP = PADDING + HEADING_HEIGHT;
export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 72;
export const FINAL_WIDTH = 120;
export const ROW_GAP = 16;
export const COLUMN_GAP = 64;
export const LANE_CLEARANCE = 8;
export const LANE_GAP = 10;
export const WAIT_MARKER_OFFSET = 4;

export interface MapNodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface MapEdge {
  from: string;
  to: string;
  kind: "handoff" | "wait" | "report" | "final";
  path: string;
  end: Point;
}

export interface Link {
  from: string;
  to: string;
  kind: MapEdge["kind"];
  fromStage: number;
  toStage: number;
}

export interface Route {
  link: Link;
  from: Point;
  to: Point;
  lanes: Point[];
}
