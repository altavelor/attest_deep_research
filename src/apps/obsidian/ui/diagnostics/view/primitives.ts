import { ElementNode, ReportChild, ReportNode, el, withAttrs } from "./tree";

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

export function dl(rows: readonly (readonly [string, ReportNode | string])[]): ReportNode {
  return el(
    "dl",
    "dr-dl",
    ...rows.map(([label, value]) =>
      el("div", undefined, el("dt", undefined, label), el("dd", undefined, value)),
    ),
  );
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
      el("div", "dr-card-body", ...children),
    ),
    attrs,
  );
}

export function collapsedCard(
  title: string,
  children: readonly ReportNode[],
  options: Pick<CardOptions, "id"> = {},
): ReportNode | null {
  return card(title, children, { ...options, open: false });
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

/** Draws a table whose row at an index of `below` is followed by a full-width row holding that node. */
export function dataTable(
  headers: readonly string[],
  rows: readonly (readonly ReportChild[])[],
  below: readonly (ReportNode | null)[] = [],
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
    ...rows.flatMap((cells, index) => [
      el("tr", undefined, ...cells.map((cell) => el("td", undefined, cell))),
      below[index]
        ? el(
            "tr",
            undefined,
            withAttrs(el("td", undefined, below[index]), { colspan: String(headers.length) }),
          )
        : null,
    ]),
  );
  return el("div", "dr-scroll", el("table", "dr-table", head, body));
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
