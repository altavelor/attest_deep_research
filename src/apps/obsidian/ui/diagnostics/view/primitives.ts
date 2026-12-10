import { ElementNode, ReportChild, ReportNode, el, textLength, withAttrs, withLazy } from "./tree";

const WIDE_FACT_CHARS = 40;

export type BadgeVariant = "success" | "warning" | "danger" | "accent" | "neutral";

export function classToken(value: unknown): string {
  const raw =
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";
  return raw.replace(/[^a-zA-Z0-9_-]/g, "-");
}

export function badge(label: string, variant: BadgeVariant = "neutral"): ElementNode {
  return el("span", `dr-badge dr-badge-${classToken(variant)}`, label);
}

export function tag(label: string): ElementNode {
  return el("span", "dr-tag", label);
}

export function yesNo(value: boolean): ElementNode {
  return value ? badge("yes", "success") : badge("no", "neutral");
}

export function sub(title: string): ElementNode {
  return el("h4", "dr-sub", title);
}

export function code(value: string | number): ElementNode {
  return el("code", undefined, value);
}

export function callout(variant: BadgeVariant, ...children: ReportChild[]): ElementNode {
  return el("div", `dr-callout dr-callout-${classToken(variant)}`, ...children);
}

export function bulletList(items: readonly string[]): ElementNode {
  return el("ul", "dr-list", ...items.map((item) => el("li", undefined, item)));
}

/** Interleaves the present items with a text separator so inline lists read as separated text. */
export function joined(items: readonly ReportChild[], separator = ", "): ElementNode {
  const parts: ReportChild[] = [];
  for (const item of items) {
    if (item === null || item === false) continue;
    if (parts.length > 0) parts.push(separator);
    parts.push(item);
  }
  return el("span", undefined, ...parts);
}

/** Draws label and value pairs as a grid of fact cells; a long value takes a whole row. */
export function dl(rows: readonly (readonly [string, ReportChild])[]): ReportNode {
  return el(
    "dl",
    "dr-facts",
    ...rows.map(([label, value]) => {
      const length =
        typeof value === "object" && value ? textLength(value) : String(value ?? "").length;
      return el(
        "div",
        length > WIDE_FACT_CHARS ? "dr-fact-wide" : undefined,
        el("dt", undefined, label),
        el("dd", undefined, value),
      );
    }),
  );
}

/** Draws a titled panel; `suffix` follows the title in normal case, for example a query. */
export function panel(
  title: string,
  children: readonly ReportChild[],
  suffix?: string,
): ReportNode {
  return el(
    "div",
    "dr-panel",
    el("h4", "dr-sub", title, suffix && el("span", "dr-panel-suffix", suffix)),
    ...children,
  );
}

function isSubHeading(node: ReportNode): node is ElementNode {
  return !("text" in node) && node.tag === "h4" && node.cls === "dr-sub";
}

function isPanel(node: ReportNode): boolean {
  return !("text" in node) && (node.cls === "dr-panel" || node.cls === "dr-panels");
}

/** Wraps each sub heading and the nodes after it, up to the next heading or panel, into one panel. */
export function groupPanels(children: readonly ReportNode[]): ReportNode[] {
  const result: ReportNode[] = [];
  let open: { heading: ElementNode; body: ReportNode[] } | null = null;
  const close = () => {
    if (open) result.push(el("div", "dr-panel", open.heading, ...open.body));
    open = null;
  };
  for (const node of children) {
    if (isSubHeading(node)) {
      close();
      open = { heading: node, body: [] };
    } else if (isPanel(node)) {
      close();
      result.push(node);
    } else if (open) {
      open.body.push(node);
    } else {
      result.push(node);
    }
  }
  close();
  return result;
}

export interface CardOptions {
  open?: boolean;
  id?: string;
}

/** Draws a collapsible card, open unless told otherwise, and returns null when it has nothing to show. */
export function card(
  title: string,
  children: readonly ReportNode[],
  options: CardOptions = {},
): ReportNode | null {
  if (children.length === 0) return null;
  const attrs: Record<string, string> = {};
  if (options.id) attrs.id = options.id;
  if (options.open ?? true) attrs.open = "";
  return withAttrs(
    el(
      "details",
      "dr-card",
      el("summary", "dr-card-title", title),
      el("div", "dr-card-body", ...groupPanels(children)),
    ),
    attrs,
  );
}

export interface LazyDetailsOptions {
  open?: boolean;
  id?: string;
  cls?: string;
}

/** Draws a disclosure whose body is built by `build` when the emitter first needs it: at once when open, otherwise when the reader first opens it. */
export function lazyDetails(
  summary: ReportChild[],
  build: () => readonly ReportNode[],
  options: LazyDetailsOptions = {},
): ElementNode {
  const attrs: Record<string, string> = {};
  if (options.id) attrs.id = options.id;
  if (options.open) attrs.open = "";
  return withLazy(
    withAttrs(el("details", options.cls, el("summary", "dr-lazy-title", ...summary)), attrs),
    build,
  );
}

/** Draws a meter whose width is a pre-defined class for the percent rounded to the nearest five. */
export function utilizationBar(percent: number, tone: string): ReportNode {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  const step = Math.round(clamped / 5) * 5;
  return withAttrs(
    el("div", "dr-bar", el("div", `dr-fill dr-fill-${step} dr-tone-${classToken(tone)}`)),
    {
      role: "meter",
      "aria-valuenow": String(clamped),
      "aria-valuemax": "100",
    },
  );
}

/** Draws a table in a scrolling wrapper; `cls` adds a modifier class to the table. */
export function dataTable(
  headers: readonly string[],
  rows: readonly (readonly ReportChild[])[],
  cls?: string,
): ReportNode {
  const head =
    headers.length > 0
      ? el(
          "thead",
          undefined,
          el("tr", undefined, ...headers.map((name) => el("th", undefined, name))),
        )
      : null;
  const body = el(
    "tbody",
    undefined,
    ...rows.map((cells) => el("tr", undefined, ...cells.map((cell) => el("td", undefined, cell)))),
  );
  return el("div", "dr-scroll", el("table", cls ? `dr-table ${cls}` : "dr-table", head, body));
}

export function mono(value: string | number): ElementNode {
  return el("span", "dr-mono", value);
}

export function muted(value: string | number): ElementNode {
  return el("span", "dr-muted", value);
}

/** Draws the one muted line a section shows for a data group that reports saved before this version lack. */
export function notRecorded(group: string): ReportNode {
  return el("p", "dr-muted", `Not recorded in this version: ${group}`);
}
