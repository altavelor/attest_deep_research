import { formatCount, formatDuration } from "../report/format";
import { TimelineModel, TimelineRow } from "../report/rows";
import { card, classToken, notRecorded } from "./primitives";
import { SECTION_IDS } from "./sectionIds";
import { ReportNode, el, withAttrs } from "./tree";

const TICKS = 5;

function gap(columns: number): ReportNode | null {
  return columns > 0 ? withAttrs(el("td", "dr-timeline-gap"), { colspan: String(columns) }) : null;
}

function barTitle(row: TimelineRow): string {
  const parts = [row.label];
  if (row.durationMs !== undefined) parts.push(formatDuration(row.durationMs));
  if (row.state) parts.push(row.state);
  if (row.tokens !== undefined) parts.push(`${formatCount(row.tokens)} tokens`);
  return parts.join(" · ");
}

function barClass(row: TimelineRow): string {
  const failed = row.state === "failed" ? " dr-bar-failed" : "";
  return `dr-timeline-bar dr-bar-${classToken(row.kind)}${failed}`;
}

function rowNode(row: TimelineRow, columns: number): ReportNode {
  const rest = columns - row.startColumn - row.spanColumns;
  return el(
    "tr",
    undefined,
    withAttrs(el("th", "dr-timeline-label", row.label), { title: row.label }),
    gap(row.startColumn),
    withAttrs(el("td", barClass(row)), {
      colspan: String(row.spanColumns),
      title: barTitle(row),
    }),
    gap(rest),
  );
}

function axisNode(model: TimelineModel): ReportNode {
  const width = String(model.columns / TICKS);
  const ticks = Array.from({ length: TICKS }, (_, index) =>
    withAttrs(
      el(
        "th",
        "dr-timeline-tick",
        `+${formatDuration(Math.round((model.totalMs * index) / TICKS))}`,
      ),
      { colspan: width },
    ),
  );
  return el("thead", undefined, el("tr", undefined, el("th", "dr-timeline-label"), ...ticks));
}

/** Draws stages and branch sessions as bars on a fixed column grid with no inline style, or null when no row has both times. */
export function timelineNode(model: TimelineModel): ReportNode | null {
  if (model.rows.length === 0) return null;
  const table = el(
    "table",
    "dr-timeline",
    axisNode(model),
    el("tbody", undefined, ...model.rows.map((row) => rowNode(row, model.columns))),
  );
  return card(
    "Timeline",
    [
      el("div", "dr-scroll", table),
      el("p", "dr-note", `Total span ${formatDuration(model.totalMs)}`),
    ],
    { id: SECTION_IDS.timeline },
  );
}

/** Draws the Timeline card holding the one line that says the run's times were not recorded. */
export function missingTimelineNode(): ReportNode | null {
  return card("Timeline", [notRecorded("timeline")], { id: SECTION_IDS.timeline });
}
