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
  const admitted =
    sumCounts(imports.map((run) => run.admittedEvidence)) ??
    sumCounts(runs.map((run) => run.childEvidence));
  const dropped = sumCounts(imports.map((run) => run.droppedEvidence));
  const opened = sumCounts(runs.map((run) => run.fetches));
  return {
    branchId: row.branchId,
    title: row.title,
    found: dropped === null || admitted === null ? null : admitted + dropped,
    admitted,
    dropped,
    opened,
    citedByFinding: row.citations,
    unread: countOf(work.unreadSources) ?? null,
    readPercent: readPercent(opened, admitted),
  };
}

function totalRow(funnel: readonly FunnelRow[]): FunnelRow {
  const sum = (pick: (row: FunnelRow) => number | null) => sumCounts(funnel.map(pick));
  const admitted = sum((row) => row.admitted);
  const dropped = sum((row) => row.dropped);
  const opened = sum((row) => row.opened);
  return {
    branchId: "",
    title: "Total",
    found: admitted === null || dropped === null ? null : admitted + dropped,
    admitted,
    dropped,
    opened,
    citedByFinding: funnel.reduce((count, row) => count + row.citedByFinding, 0),
    unread: sum((row) => row.unread),
    readPercent: readPercent(opened, admitted),
  };
}

function readPercent(opened: number | null, admitted: number | null): number | null {
  if (opened === null || admitted === null || admitted <= 0) return null;
  return Math.round((100 * opened) / admitted);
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
