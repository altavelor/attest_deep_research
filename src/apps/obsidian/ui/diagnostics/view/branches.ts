import { formatClock, formatDuration } from "../report/format";
import { BranchRow, StageRow } from "../report/rows";
import { BadgeVariant, badge, card, dataTable, notRecorded } from "./primitives";
import { SECTION_IDS } from "./sectionIds";
import { ReportChild, ReportNode, compact, el } from "./tree";

const SHOWN_ROWS = 10;
const NONE = "—";

const STATE_VARIANTS: Record<string, BadgeVariant> = {
  completed: "success",
  failed: "danger",
  skipped: "warning",
  blocked: "warning",
};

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

function toolsText(tools: Record<string, number>): string {
  const entries = Object.entries(tools);
  return entries.length === 0
    ? NONE
    : entries.map(([name, count]) => `${name} ${count}`).join(", ");
}

const BRANCH_COLUMNS: Column<BranchRow>[] = [
  {
    header: "Branch",
    cell: (row) =>
      el(
        "div",
        undefined,
        row.title,
        el(
          "div",
          "dr-muted",
          [row.branchId, row.workId, row.scope, row.priority].filter(Boolean).join(" · "),
        ),
      ),
  },
  { header: "Kind", cell: (row) => row.kind },
  {
    header: "Runner / session",
    cell: (row) =>
      el("div", undefined, row.runner, row.sessionId && el("div", "dr-mono", row.sessionId)),
  },
  { header: "State", cell: (row) => badge(row.state, STATE_VARIANTS[row.state] ?? "neutral") },
  { header: "Attempts", cell: (row) => row.attempts },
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
  { header: "Rounds", cell: (row) => orNone(row.rounds) },
  { header: "Searches", cell: (row) => orNone(row.searches) },
  { header: "Tools", cell: (row) => toolsText(row.tools) },
  { header: "Evidence", cell: (row) => orNone(row.evidenceItems) },
  {
    header: "Finding",
    cell: (row) =>
      `${row.findingChars} chars · ${row.citations} cites${row.partial ? " · partial" : ""}`,
  },
  {
    header: "Depends on",
    cell: (row) => row.dependsOn.join(", "),
    drawn: (rows) => rows.some((row) => row.dependsOn.length > 0),
  },
  {
    header: "Issues",
    cell: (row) => el("div", undefined, ...row.errors.map((error) => el("div", undefined, error))),
    drawn: (rows) => rows.some((row) => row.errors.length > 0),
  },
];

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
];

/** Draws one row per work, the first ten visible and the rest behind a closed disclosure, or null without rows. */
export function branchTableNode(rows: readonly BranchRow[], omittedWorks = 0): ReportNode | null {
  if (rows.length === 0) return null;
  const columns = drawnColumns(BRANCH_COLUMNS, rows);
  const rest = rows.slice(SHOWN_ROWS);
  const attempted = rows.some((row) => row.attempts > 0);
  const timed = rows.some((row) => row.startedAt !== undefined || row.endedAt !== undefined);
  return card(
    "Branches",
    compact([
      columnTable(columns, rows.slice(0, SHOWN_ROWS)),
      rest.length > 0 &&
        el(
          "details",
          "dr-more",
          el("summary", undefined, `Show ${rest.length} more`),
          columnTable(columns, rest),
        ),
      omittedWorks > 0 && el("p", "dr-note", `${omittedWorks} more works omitted`),
      attempted && !timed && notRecorded("branch times"),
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
