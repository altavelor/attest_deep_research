import type { SubAgentSessionTrace } from "@core/diagnostics";
import { formatClock, formatDuration } from "../report/format";
import { BranchRow, StageRow } from "../report/rows";
import {
  BadgeVariant,
  badge,
  callout,
  card,
  dataTable,
  dl,
  mono,
  notRecorded,
  tag,
} from "./primitives";
import { SECTION_IDS } from "./sectionIds";
import { sessionTraceNode } from "./sessionTrace";
import { ReportChild, ReportNode, compact, el } from "./tree";

const SHOWN_ROWS = 10;
const NONE = "—";

const STATE_VARIANTS: Record<string, BadgeVariant> = {
  completed: "success",
  failed: "danger",
  skipped: "warning",
  blocked: "warning",
};

type Fact = readonly [string, ReportChild];

interface Column<Row> {
  header: string;
  cell(row: Row): ReportChild;
  drawn?(rows: readonly Row[]): boolean;
}

function columnTable<Row>(columns: readonly Column<Row>[], rows: readonly Row[]): ReportNode {
  return dataTable(
    columns.map((column) => column.header),
    rows.map((row) => columns.map((column) => column.cell(row))),
  );
}

function drawnColumns<Row>(columns: readonly Column<Row>[], rows: readonly Row[]): Column<Row>[] {
  return columns.filter((column) => column.drawn?.(rows) ?? true);
}

function orNone(value: string | number | null | undefined): string | number {
  return value ?? NONE;
}

function branchNode(row: BranchRow, trace: ReportNode | undefined): ReportNode {
  const ids = [row.branchId, row.workId, row.scope, row.priority].filter(Boolean).join(" · ");
  const pairs: (Fact | null)[] = [
    ["Runner", row.runner],
    row.sessionId ? ["Session", mono(row.sessionId)] : null,
    ["Attempts", row.attempts],
    row.startedAt === undefined ? null : ["Start (UTC)", formatClock(row.startedAt)],
    row.durationMs === undefined ? null : ["Duration", formatDuration(row.durationMs)],
    ["Rounds", orNone(row.rounds)],
    ["Searches", orNone(row.searches)],
    ["Pages opened", orNone(row.opened)],
    ["Sources found", orNone(row.sources)],
    [
      "Finding",
      `${row.findingChars} chars · ${row.citations} cites${row.partial ? " · partial" : ""}`,
    ],
    row.dependsOn.length > 0 ? ["Depends on", row.dependsOn.join(", ")] : null,
  ];
  const tools = Object.entries(row.tools).map(([name, count]) => tag(`${name} ${count}`));
  return el(
    "div",
    "dr-branch",
    el(
      "div",
      "dr-branch-head",
      el("strong", undefined, row.title),
      badge(row.kind, "neutral"),
      badge(row.state, STATE_VARIANTS[row.state] ?? "neutral"),
    ),
    ids && el("p", "dr-muted", ids),
    dl(pairs.filter((pair): pair is Fact => pair !== null)),
    tools.length > 0 && el("div", "dr-branch-tools", ...tools),
    row.errors.length > 0 &&
      callout("danger", ...row.errors.map((error) => el("div", undefined, error))),
    trace,
  );
}

function branchList(rows: readonly BranchRow[], traces: ReadonlyMap<BranchRow, ReportNode>) {
  return el("div", "dr-branches", ...rows.map((row) => branchNode(row, traces.get(row))));
}

const STAGE_COLUMNS: Column<StageRow>[] = [
  { header: "Stage", cell: (row) => row.stage },
  {
    header: "Start (UTC)",
    cell: (row) => formatClock(row.startedAt),
    drawn: (rows) => rows.some((row) => row.startedAt !== undefined),
  },
  {
    header: "Duration",
    cell: (row) => (row.durationMs === undefined ? NONE : formatDuration(row.durationMs)),
    drawn: (rows) => rows.some((row) => row.durationMs !== undefined),
  },
  { header: "Input", cell: (row) => row.inputTokens },
  { header: "Output", cell: (row) => row.outputTokens },
  {
    header: "Requests",
    cell: (row) => orNone(row.requests),
    drawn: (rows) => rows.some((row) => row.requests !== undefined),
  },
  {
    header: "Output-limited",
    cell: (row) =>
      row.limitedRequests
        ? el("span", "dr-cell-warning", row.limitedRequests)
        : orNone(row.limitedRequests),
    drawn: (rows) => rows.some((row) => row.limitedRequests !== undefined),
  },
  {
    header: "Extraction",
    cell: (row) =>
      row.extractionRequests === undefined
        ? NONE
        : `${row.extractionRequests} / ${row.limitedExtractionRequests ?? 0}`,
    drawn: (rows) => rows.some((row) => row.extractionRequests !== undefined),
  },
];

/** Returns the traces that no branch row names as its session, in their original order. */
export function unmatchedTraces(
  rows: readonly BranchRow[],
  traces: readonly SubAgentSessionTrace[],
): SubAgentSessionTrace[] {
  const named = new Set(rows.map((row) => row.sessionId));
  return traces.filter((trace) => !named.has(trace.sessionId));
}

/**
 * Draws one block per work, the first ten visible and the rest behind a closed disclosure, or null
 * without rows. The trace of a work's session is drawn inside the first block naming it.
 */
export function branchTableNode(
  rows: readonly BranchRow[],
  omittedWorks = 0,
  traces: readonly SubAgentSessionTrace[] = [],
): ReportNode | null {
  if (rows.length === 0) return null;
  const claimed = new Map<BranchRow, ReportNode>();
  const placed = new Set<string>();
  for (const row of rows) {
    const trace = traces.find((entry) => entry.sessionId === row.sessionId);
    if (!trace || placed.has(trace.sessionId)) continue;
    placed.add(trace.sessionId);
    claimed.set(row, sessionTraceNode(trace));
  }
  const rest = rows.slice(SHOWN_ROWS);
  const attempted = rows.some((row) => row.attempts > 0);
  const timed = rows.some((row) => row.startedAt !== undefined || row.endedAt !== undefined);
  return card(
    "Branches",
    compact([
      branchList(rows.slice(0, SHOWN_ROWS), claimed),
      rest.length > 0 &&
        el(
          "details",
          "dr-more",
          el("summary", undefined, `Show ${rest.length} more`),
          branchList(rest, claimed),
        ),
      omittedWorks > 0 && el("p", "dr-note", `${omittedWorks} more works omitted`),
      attempted && !timed && notRecorded("branch times"),
      traces.length === 0 &&
        rows.some((row) => row.runner === "sub-agent") &&
        notRecorded("sub-agent traces"),
    ]),
    { id: SECTION_IDS.branches },
  );
}

/** Draws the token, time and output-limit figures of each stage, or null without rows. */
export function stageTableNode(rows: readonly StageRow[]): ReportNode | null {
  if (rows.length === 0) return null;
  const timed = rows.some((row) => row.startedAt !== undefined || row.endedAt !== undefined);
  return card(
    "Stages",
    compact([
      columnTable(drawnColumns(STAGE_COLUMNS, rows), rows),
      !timed && notRecorded("stage times"),
    ]),
    { id: SECTION_IDS.stages },
  );
}
