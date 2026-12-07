import type { DeepResearchQuality, SubAgentSessionTrace } from "@core/diagnostics";
import { BranchRow, branchRows } from "./rows";
import { MAX_READ_COUNT, Rec, countOf, recordsOf, sumCounts, textOf } from "./rowReaders";
import { totalTokens } from "./totals";
import { DiagnosticReportV3 } from "./types";

export const SHALLOW_SEARCH_SHARE = 0.25;
export const SHALLOW_OPENED_MAX = 1;
export const LOW_READ_PERCENT = 40;
export const MIN_ADMITTED_FOR_READ_CHECK = 5;

export interface FunnelRow {
  branchId: string;
  title: string;
  found: number | null;
  admitted: number | null;
  dropped: number | null;
  opened: number | null;
  citedByFinding: number;
  unread: number | null;
  citedUnread: number | null;
  openedPercent: number | null;
  readPercent: number | null;
}

export interface Scorecard {
  funnel: FunnelRow[];
  total: FunnelRow;
  citedByReport: number | null;
  integrity: {
    unavailableCitations: number | null;
    removedCitations: number | null;
    uncitedFindings: number;
    uncitedBranches: number;
  };
  statementCoveragePercent: number | null;
  citationsPer100Words: number | null;
  verification: DeepResearchQuality["verification"];
  efficiency: { tokensPerCitedSource: number | null; shallowBranches: string[] };
}

interface BranchData {
  row: BranchRow;
  runs: Rec[];
  traces: SubAgentSessionTrace[];
  work: Rec;
}

/** Returns the source funnel, citation integrity, verification and efficiency figures of a Deep Research report, or null for any other report. */
export function qualityScorecard(report: DiagnosticReportV3): Scorecard | null {
  if (!report.deepResearch) return null;
  const quality = report.deepResearch.quality;
  const sources = quality?.report ?? null;
  const rows = branchRows(report);
  const branches = gatherBranches(report, rows);
  const funnel = branches.map(funnelRow);
  const total = totalRow(funnel);
  const coverage = report.answer?.stats?.citations;
  return {
    funnel,
    total,
    citedByReport: sources ? sources.sourcesCited : null,
    integrity: {
      unavailableCitations: sumCounts(
        traceRuns(report.subAgents).map((run) => run.unavailableCitations),
      ),
      removedCitations: sources ? sources.removedCitations : null,
      uncitedFindings: rows.filter((row) => row.findingChars > 0 && row.citations === 0).length,
      uncitedBranches: sources ? sources.uncitedBranches.length : 0,
    },
    statementCoveragePercent: countOf(coverage?.sentenceCoverage) ?? null,
    citationsPer100Words: countOf(coverage?.per100Words) ?? null,
    verification: quality?.verification ?? null,
    efficiency: {
      tokensPerCitedSource: tokensPerSource(report, sources?.sourcesCited ?? 0),
      shallowBranches: branches.filter(isShallow).map((branch) => branch.row.branchId),
    },
  };
}

/** Sums the unavailable citations of the saved traces per branch, falling back to the session id for a trace without a branch. */
export function unavailableByBranch(
  traces: readonly SubAgentSessionTrace[] | undefined,
): Map<string, number> {
  const byBranch = new Map<string, number>();
  for (const trace of traces ?? []) {
    const unavailable = sumCounts(trace.runs.map((run) => run.unavailableCitations));
    if (unavailable === null) continue;
    const key = trace.branchId ?? trace.sessionId;
    byBranch.set(key, (byBranch.get(key) ?? 0) + unavailable);
  }
  return byBranch;
}

function gatherBranches(report: DiagnosticReportV3, rows: readonly BranchRow[]): BranchData[] {
  const works = new Map<string, Rec>();
  const runsOfBranch = new Map<string, Rec[]>();
  for (const work of recordsOf(report.deepResearch?.works)) {
    const workId = textOf(work.workId);
    if (workId !== undefined) works.set(workId, work);
    const branchId = textOf(work.branchId) ?? "";
    runsOfBranch.set(branchId, [...(runsOfBranch.get(branchId) ?? []), ...recordsOf(work.runs)]);
  }
  return rows
    .filter((row) => row.kind === "gather" && row.attempts > 0)
    .map((row) => {
      const work = works.get(row.workId) ?? {};
      const runs = runsOfBranch.get(row.branchId) ?? [];
      const sessions = new Set([row.sessionId, ...runs.map((run) => textOf(run.sessionId))]);
      const traces = (report.subAgents ?? []).filter(
        (trace) => trace.branchId === row.branchId || sessions.has(trace.sessionId),
      );
      return { row, runs, traces, work };
    });
}

function traceRuns(traces: readonly SubAgentSessionTrace[] | undefined) {
  return (traces ?? []).flatMap((trace) => trace.runs);
}

function funnelRow({ row, runs, traces, work }: BranchData): FunnelRow {
  const imports = traceRuns(traces);
  const imported = imports.filter((run) => countOf(run.admittedEvidence) !== undefined);
  const admitted =
    sumCounts(imports.map((run) => run.admittedEvidence)) ??
    sumCounts(runs.map((run) => run.childEvidence));
  const dropped = imported.length > 0 ? sumAll(imported.map((run) => run.droppedEvidence)) : null;
  const opened = sumCounts(runs.map((run) => run.fetches));
  const unread = countOf(work.unreadSources) ?? null;
  const citedUnread = countOf(work.citedUnreadSources) ?? null;
  return {
    branchId: row.branchId,
    title: row.title,
    found: dropped === null || admitted === null ? null : admitted + dropped,
    admitted,
    dropped,
    opened,
    citedByFinding: row.citations,
    unread,
    citedUnread,
    openedPercent: share(opened, admitted),
    readPercent: readShare(row.citations, citedUnread),
  };
}

function totalRow(funnel: readonly FunnelRow[]): FunnelRow {
  const sum = (pick: (row: FunnelRow) => number | null) => sumCounts(funnel.map(pick));
  const sumKnown = (pick: (row: FunnelRow) => number | null) => sumAll(funnel.map(pick));
  const admitted = sum((row) => row.admitted);
  const opened = sum((row) => row.opened);
  const unread = sumKnown((row) => row.unread);
  const citedUnread = sumKnown((row) => row.citedUnread);
  const cited = funnel.reduce((count, row) => count + row.citedByFinding, 0);
  return {
    branchId: "",
    title: "Total",
    found: sumKnown((row) => row.found),
    admitted,
    dropped: sumKnown((row) => row.dropped),
    opened,
    citedByFinding: cited,
    unread,
    citedUnread,
    openedPercent: share(opened, admitted),
    readPercent: readShare(cited, citedUnread),
  };
}

/** Returns the sum when every value is a valid count, else null, so one unknown part keeps the whole unknown. */
function sumAll(values: readonly unknown[]): number | null {
  return values.length > 0 && values.every((value) => countOf(value) !== undefined)
    ? sumCounts(values)
    : null;
}

function share(part: number | null, whole: number | null): number | null {
  if (part === null || whole === null || whole <= 0) return null;
  return Math.round((100 * part) / whole);
}

/** Returns the percent of cited sources that were opened, from the cited count and the count of cited sources never opened. */
function readShare(cited: number, unread: number | null): number | null {
  if (unread === null || cited <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((100 * (cited - unread)) / cited)));
}

function isShallow({ runs }: BranchData): boolean {
  const searches = sumCounts(runs.map((run) => run.searches));
  const allocated = sumCounts(runs.map((run) => run.allocatedSearches));
  const opened = sumCounts(runs.map((run) => run.fetches));
  return (
    searches !== null &&
    allocated !== null &&
    allocated > 0 &&
    opened !== null &&
    searches < allocated * SHALLOW_SEARCH_SHARE &&
    opened <= SHALLOW_OPENED_MAX
  );
}

function tokensPerSource(report: DiagnosticReportV3, cited: number): number | null {
  const tokens = totalTokens(report);
  if (!tokens || cited <= 0) return null;
  const total = tokens.inputTokens + tokens.outputTokens;
  return total > 0 ? Math.min(MAX_READ_COUNT, Math.round(total / cited)) : null;
}
