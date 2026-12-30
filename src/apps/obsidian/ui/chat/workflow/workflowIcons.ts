import type { ToolIconKey } from "@core/agent";

export type IconShape =
  | { d: string }
  | { circle: readonly [cx: number, cy: number, r: number]; fill?: true }
  | { rect: readonly [x: number, y: number, w: number, h: number, rx: number] };

export type WorkflowIconKey =
  | ToolIconKey
  | "reasoning"
  | "checkpoint"
  | "finalizing"
  | "answer"
  | "failed"
  | "alert"
  | "ring"
  | "stopped"
  | "dot";

export const WORKFLOW_ICON_SHAPES: Readonly<Record<WorkflowIconKey, readonly IconShape[]>> = {
  search: [{ circle: [6.65, 6.65, 3.8] }, { d: "m9.5 9.5 3.5 3.5" }],
  database: [{ d: "M3 4c0-2 10-2 10 0s-10 2-10 0zM3 4v8c0 2 10 2 10 0V4M3 8c0 2 10 2 10 0" }],
  document: [{ d: "M3.5 2.5h9v11h-9zM5.5 5.5h5M5.5 8h5M5.5 10.5h5" }],
  outline: [
    { circle: [3, 4, 0.7], fill: true },
    { circle: [3, 8, 0.7], fill: true },
    { circle: [3, 12, 0.7], fill: true },
    { d: "M6 4h7M6 8h5M6 12h7" },
  ],
  summary: [{ d: "M3 4h10M3 8h8M3 12h6" }],
  info: [{ circle: [8, 8, 5.5] }, { circle: [8, 5, 0.75], fill: true }, { d: "M8 8v3" }],
  link: [
    {
      d: "M6.7 5.5 8.4 3.8a2.7 2.7 0 0 1 3.8 3.8L10.5 9.3M9.3 10.5 7.6 12.2a2.7 2.7 0 0 1-3.8-3.8l1.7-1.7M6.5 9.5l3-3",
    },
  ],
  "fetch-page": [{ d: "M2.5 11.5v2h11v-2M8 2.5v8M5 7.5l3 3 3-3" }],
  "download-file": [{ d: "M3 12.5h10M8 2v8M5 7l3 3 3-3" }],
  "check-box": [{ rect: [2.6, 2.6, 10.8, 10.8, 2] }, { d: "m5.1 8 2 2 3.8-4" }],
  note: [{ d: "M3.5 2.5h9v8l-3 3h-6zM9.5 13.5v-3h3M5.5 6h5M5.5 8.5h4" }],
  plus: [{ circle: [8, 8, 5.5] }, { d: "M5.5 8h5M8 5.5v5" }],
  edit: [
    { d: "M3.2 10.5 2.6 13.4l2.9-.6" },
    { d: "m4 9.5 6.7-6.7 2.8 2.8-6.7 6.7zM9.5 4l2.7 2.7" },
  ],
  trash: [{ d: "M4 5.6 4.7 13h6.6l.7-7.4M6.5 7.5v3.2M9.5 7.5v3.2M3 4h10M6 4V2.5h4V4" }],
  calculator: [
    { rect: [3, 2, 10, 12, 2] },
    { d: "M5.5 5h5M5.5 8.1h.1M10.4 8.1h.1M5.5 11h.1M10.4 11h.1" },
  ],
  images: [
    { rect: [2.4, 3, 11.2, 10, 1.8] },
    { circle: [6, 6.5, 1.1], fill: true },
    { d: "m3.4 11 3-3 2.2 2 1.4-1.3 2.6 2.6" },
  ],
  chart: [{ d: "M3 3v10h10M5.5 10V8M8.5 10V5.5M11.5 10V3.8" }],
  question: [
    { d: "M4.5 3h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7l-3.5 2v-2a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2z" },
    { d: "M6.5 6.4a1.5 1.5 0 1 1 2.4 1.2q-.9.7-.9 1.1M8 10h.1" },
  ],
  robot: [
    { rect: [3, 5, 10, 7.5, 2] },
    { d: "M8 2.5V5M1.5 8.5H3M13 8.5h1.5" },
    { circle: [6, 8.5, 0.75], fill: true },
    { circle: [10, 8.5, 0.75], fill: true },
  ],
  check: [{ d: "m3.4 8 3 3 6.2-6.5" }],
  clock: [{ circle: [8, 8, 5.5] }, { d: "M8 4.5V8l2.4 1.4" }],
  layers: [
    { d: "m8 2 6 3.4-6 3.4-6-3.4z" },
    { d: "m2 8 6 3.3L14 8" },
    { d: "m2 10.6 6 3.3 6-3.3" },
  ],
  reasoning: [{ d: "M5.6 4.5 2.1 8l3.5 3.5" }, { d: "m10.4 4.5 3.5 3.5-3.5 3.5" }],
  checkpoint: [{ d: "M3 4h10M3 8h10M3 12h9" }],
  finalizing: [{ d: "M8 2.3 9.2 6.7 13.5 8l-4.3 1.3L8 13.7 6.8 9.3 2.5 8l4.3-1.3z" }],
  answer: [{ d: "M3 3.5h10v7.5H7l-3.5 2v-2H3zM5.5 6.5h5M5.5 8.5h3" }],
  failed: [{ d: "m4.5 4.5 7 7m0-7-7 7" }],
  alert: [{ d: "M8 2.5 14 13H2zM8 6v3M8 11h.1" }],
  ring: [{ d: "M13 8 A5 5 0 0 1 5.59 12.38" }, { d: "M3 8 A5 5 0 0 1 10.41 3.62" }],
  stopped: [{ rect: [4, 4, 8, 8, 1.5] }],
  dot: [{ circle: [8, 8, 3], fill: true }],
};

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_CLASS = "attest-chat__workflow-icon";
const FILL_CLASS = "attest-chat__workflow-icon-fill";

function appendSvgElement(
  parent: HTMLElement | SVGElement,
  tag: keyof SVGElementTagNameMap,
  attributes: Record<string, string | number>,
): SVGElement {
  const element = parent.ownerDocument.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, String(value));
  }
  parent.appendChild(element);
  return element;
}

export function createSvgIcon(
  parent: HTMLElement,
  shapes: readonly IconShape[],
  cls?: string,
): SVGElement {
  const svg = appendSvgElement(parent, "svg", {
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
    class: cls ? [ICON_CLASS, cls].join(" ") : ICON_CLASS,
  });
  for (const shape of shapes) {
    if ("d" in shape) {
      appendSvgElement(svg, "path", { d: shape.d });
    } else if ("circle" in shape) {
      const [cx, cy, r] = shape.circle;
      const circle = appendSvgElement(svg, "circle", { cx, cy, r });
      if (shape.fill) circle.classList.add(FILL_CLASS);
    } else {
      const [x, y, width, height, rx] = shape.rect;
      appendSvgElement(svg, "rect", { x, y, width, height, rx });
    }
  }
  return svg;
}

export function createWorkflowIcon(
  parent: HTMLElement,
  key: WorkflowIconKey,
  cls?: string,
): SVGElement {
  return createSvgIcon(parent, WORKFLOW_ICON_SHAPES[key], cls);
}
