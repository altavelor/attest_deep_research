import { RunFlow } from "./types";
import {
  Rec,
  countOf,
  listOf,
  mergeToolCounts,
  recordOf,
  recordsOf,
  sumCounts,
  textOf,
  timeSpan,
  timeText,
} from "./rowReaders";

export const TIMELINE_COLUMNS = 50;

const SUB_AGENT_RUNNER = /^sub-agent(?: (.+))?$/;
const UNKNOWN_SESSION = "unknown";
const ISSUE_STATES = new Set(["failed", "skipped", "blocked"]);
const WORK_KINDS = new Set(["gather", "test", "follow-up"]);

export interface StageRow {
  stage: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  inputTokens: number;
  outputTokens: number;
  requests?: number;
  limitedRequests?: number;
  extractionRequests?: number;
  limitedExtractionRequests?: number;
}

export interface BranchRow {
  workId: string;
  kind: "gather" | "test" | "follow-up";
  branchId: string;
  title: string;
  scope: string;
  priority: string;
  dependsOn: string[];
  runner: "main" | "sub-agent" | "none";
  sessionId?: string;
  state: string;
  attempts: number;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  rounds: number | null;
  searches: number | null;
  tools: Record<string, number>;
  opened: number | null;
  sources: number | null;
  findingChars: number;
  citations: number;
  partial: boolean;
  errors: string[];
}

export interface TimelineRow {
  id: string;
  label: string;
  kind: "stage" | "gather" | "test" | "follow-up";
  startColumn: number;
  spanColumns: number;
  state?: string;
  tokens?: number;
  durationMs?: number;
}

export interface TimelineModel {
  columns: typeof TIMELINE_COLUMNS;
  rows: TimelineRow[];
  totalMs: number;
}

/** Lists the recorded stages with their duration when both times are valid; unreadable entries are skipped. */
export function stageRows(report: RunFlow): StageRow[] {
  return listOf(report.deepResearch?.tokensByStage).flatMap((entry) => {
    const stage = recordOf(entry);
    const name = textOf(stage?.stage);
    if (!stage || name === undefined) return [];
    const row: StageRow = {
      stage: name,
      ...timeSpan(stage.startedAt, stage.endedAt),
      inputTokens: countOf(stage.inputTokens) ?? 0,
      outputTokens: countOf(stage.outputTokens) ?? 0,
    };
    const requests = countOf(stage.requests);
    const limited = countOf(stage.limitedRequests);
    const extraction = countOf(stage.extractionRequests);
    const limitedExtraction = countOf(stage.limitedExtractionRequests);
    if (requests !== undefined) row.requests = requests;
    if (limited !== undefined) row.limitedRequests = limited;
    if (extraction !== undefined) row.extractionRequests = extraction;
    if (limitedExtraction !== undefined) row.limitedExtractionRequests = limitedExtraction;
    return [row];
  });
}

/** Joins every work with its planned branch and folds the work's runs into one row. */
export function branchRows(report: RunFlow): BranchRow[] {
  const research = report.deepResearch;
  const planned = new Map<string, Rec>();
  for (const entry of listOf(recordOf(research?.plan)?.branches)) {
    const branch = recordOf(entry);
    const id = textOf(branch?.branchId);
    if (branch && id !== undefined) planned.set(id, branch);
  }
  return listOf(research?.works).flatMap((entry) => {
    const work = recordOf(entry);
    const workId = textOf(work?.workId);
    if (!work || workId === undefined) return [];
    return [branchRow(work, workId, planned.get(textOf(work.branchId) ?? ""))];
  });
}

function branchRow(work: Rec, workId: string, branch: Rec | undefined): BranchRow {
  const runs = recordsOf(work.runs);
  const branchId = textOf(work.branchId) ?? "";
  const state = textOf(work.state) ?? "";
  const kind = textOf(work.kind) ?? "";
  const { runner, runnerSession } = parseRunner(textOf(work.runner));
  const startedAt = runs.map((run) => timeText(run.startedAt)).find((time) => time !== undefined);
  const endedAt = runs
    .map((run) => timeText(run.endedAt))
    .reverse()
    .find((time) => time !== undefined);
  const sessionId =
    runs
      .map((run) => textOf(run.sessionId))
      .reverse()
      .find((id) => id !== undefined) ?? runnerSession;
  const row: BranchRow = {
    workId,
    kind: WORK_KINDS.has(kind) ? (kind as BranchRow["kind"]) : "gather",
    branchId,
    title: textOf(branch?.title) ?? branchId,
    scope: textOf(branch?.sourceScope) ?? "",
    priority: textOf(branch?.priority) ?? "",
    dependsOn: listOf(branch?.dependsOn).filter((id): id is string => typeof id === "string"),
    runner,
    state,
    attempts: countOf(work.attempts) ?? 0,
    ...timeSpan(startedAt, endedAt),
    rounds: sumCounts(runs.map((run) => run.rounds)),
    searches: sumCounts(runs.map((run) => run.searches)),
    tools: mergeToolCounts(runs.map((run) => run.tools)),
    opened: sumCounts(runs.map((run) => run.fetches)),
    sources: sumCounts(runs.map((run) => run.sources)),
    findingChars: countOf(work.findingChars) ?? 0,
    citations: countOf(work.citationTokens) ?? 0,
    partial: work.partial === true,
    errors: issuesOf(runs, state, work.terminalReason),
  };
  if (sessionId !== undefined) row.sessionId = sessionId;
  return row;
}

function parseRunner(runner: string | undefined): {
  runner: BranchRow["runner"];
  runnerSession?: string;
} {
  if (runner === "main") return { runner: "main" };
  const session = SUB_AGENT_RUNNER.exec(runner ?? "");
  if (!session) return { runner: "none" };
  const id = session[1];
  return id && id !== UNKNOWN_SESSION
    ? { runner: "sub-agent", runnerSession: id }
    : { runner: "sub-agent" };
}

function issuesOf(runs: readonly Rec[], state: string, terminalReason: unknown): string[] {
  const reason = ISSUE_STATES.has(state) ? textOf(terminalReason) : undefined;
  const issues = [...runs.map((run) => textOf(run.error)), reason];
  return [...new Set(issues.filter((issue): issue is string => !!issue))];
}

interface Placed {
  row: Omit<TimelineRow, "startColumn" | "spanColumns" | "durationMs">;
  startMs: number;
  durationMs: number;
}

/** Maps every stage and work that has both times onto a 50-column grid ordered by start. */
export function timelineRows(report: RunFlow): TimelineModel {
  const placed: Placed[] = [
    ...stageRows(report).map((stage) => ({
      row: {
        id: `stage:${stage.stage}`,
        label: stage.stage,
        kind: "stage" as const,
        tokens: stage.inputTokens + stage.outputTokens,
      },
      startedAt: stage.startedAt,
      durationMs: stage.durationMs,
    })),
    ...branchRows(report).map((work) => ({
      row: {
        id: work.workId,
        label: work.kind === "gather" ? work.title : `${work.title} · ${work.kind}`,
        kind: work.kind,
        state: work.state,
      },
      startedAt: work.startedAt,
      durationMs: work.durationMs,
    })),
  ].flatMap(({ row, startedAt, durationMs }) =>
    startedAt !== undefined && durationMs !== undefined
      ? [{ row, startMs: Date.parse(startedAt), durationMs }]
      : [],
  );
  if (placed.length === 0) return { columns: TIMELINE_COLUMNS, rows: [], totalMs: 0 };
  const origin = Math.min(...placed.map((item) => item.startMs));
  const totalMs = Math.max(...placed.map((item) => item.startMs + item.durationMs)) - origin;
  const scale = Math.max(totalMs, 1);
  const rows = [...placed]
    .sort((a, b) => a.startMs - b.startMs)
    .map(({ row, startMs, durationMs }) => {
      const startColumn = Math.min(
        TIMELINE_COLUMNS - 1,
        Math.floor((TIMELINE_COLUMNS * (startMs - origin)) / scale),
      );
      const span = Math.max(1, Math.ceil((TIMELINE_COLUMNS * durationMs) / scale));
      return {
        ...row,
        durationMs,
        startColumn,
        spanColumns: Math.min(span, TIMELINE_COLUMNS - startColumn),
      };
    });
  return { columns: TIMELINE_COLUMNS, rows, totalMs };
}
