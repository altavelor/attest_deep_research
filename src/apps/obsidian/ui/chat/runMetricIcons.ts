import { type IconShape, WORKFLOW_ICON_SHAPES } from "./workflow/index";

export type MetricKey = "in" | "out" | "speed" | "steps" | "cache";

export const METRIC_ICON_SHAPES: Readonly<Record<MetricKey, readonly IconShape[]>> = {
  in: [{ d: "M8 13.5v-8M5 8.5l3-3 3 3M3.5 2.5h9" }],
  out: [{ d: "M8 2.5v8M5 7.5l3 3 3-3M3.5 13.5h9" }],
  speed: [{ d: "M9 1.8 4 9h4l-1 5.2 5-7.2H8z" }],
  steps: [
    { circle: [3.5, 12.5, 1.5] },
    { circle: [12.5, 3.5, 1.5] },
    { d: "M5 12.5h4.5a2.5 2.5 0 0 0 0-5h-3a2 2 0 0 1 0-4H11" },
  ],
  cache: WORKFLOW_ICON_SHAPES.database,
};
