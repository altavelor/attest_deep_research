import { ToolCallDiagnostic } from "@core/diagnostics";
import { ThinkingLoopRound } from "./types";

export function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function formatDuration(ms: number): string {
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`;
}

/** Formats a point in time as the UTC clock time of day, or a dash when it is absent. */
export function formatClock(time: string | undefined): string {
  return time === undefined ? "—" : new Date(Date.parse(time)).toISOString().slice(11, 19);
}

/** True for a successful keyword search that surfaced zero results. */
export function isEmptySearchResult(call: ToolCallDiagnostic): boolean {
  if (call.status !== "success") return false;
  if (call.name !== "search_web" && call.name !== "search_index") return false;
  return typeof call.resultPreview === "string" && call.resultPreview.includes('"results":[]');
}

/** Provider hint embedded in a search result payload, if present. */
export function extractResultHint(call: ToolCallDiagnostic): string | null {
  const match = call.resultPreview?.match(/"hint"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1];
  }
}

export interface ToolCallGroup {
  name: string;
  count: number;
  failed: number;
  empty: number;
}

/** Aggregates a round's calls by tool name, preserving first-seen order. */
export function groupToolCalls(calls: ToolCallDiagnostic[]): ToolCallGroup[] {
  const groups = new Map<string, ToolCallGroup>();
  for (const call of calls) {
    const group = groups.get(call.name) ?? { name: call.name, count: 0, failed: 0, empty: 0 };
    group.count += 1;
    if (call.status === "failed") group.failed += 1;
    if (isEmptySearchResult(call)) group.empty += 1;
    groups.set(call.name, group);
  }
  return [...groups.values()];
}

/** One-line call summary for a collapsed round, e.g. "5× search_web ∅ · 2× fetch_web_page". */
export function toolCallSummary(calls: ToolCallDiagnostic[]): string {
  if (calls.length === 0) return "no tool calls";
  return groupToolCalls(calls)
    .map((group) => {
      const marks = [
        group.failed > 0 ? "✗" : null,
        group.empty === group.count && group.count > 0 ? "∅" : null,
      ]
        .filter(Boolean)
        .join("");
      return `${group.count}× ${group.name}${marks ? ` ${marks}` : ""}`;
    })
    .join(" · ");
}

export function reasoningChars(round: ThinkingLoopRound): number {
  return round.reasoningSegments.reduce((sum, segment) => sum + segment.chars, 0);
}

/** Rounds worth auto-expanding: failures, spins, and the answer round. */
export function isNoteworthyRound(round: ThinkingLoopRound): boolean {
  if (round.toolCalls.some((call) => call.status === "failed")) return true;
  if (round.toolCalls.length > 0 && round.toolCalls.every(isEmptySearchResult)) return true;
  return round.hadTextOutput;
}

export interface SummaryMetric {
  label: string;
  value: string;
}
