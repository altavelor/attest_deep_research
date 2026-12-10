import { formatCount, formatDuration } from "../../report/format";
import { ChatCoverage, ChatDiagnosticReport, ChatStats } from "../../report/chat/types";
import { el, ElementNode } from "../tree";
import { stampOf } from "./time";

interface Tile {
  label: string;
  value: string;
  note?: string;
}

/** Draws the statistics tiles of the chat; time, token, error, warning and compaction tiles appear only when their count is above zero. */
export function statsTiles(stats: ChatStats): ElementNode {
  const tiles: Tile[] = [
    {
      label: "Turns",
      value: String(stats.turns),
      note: `${stats.withDiagnostics} with diagnostics`,
    },
  ];
  if (stats.durationMs > 0)
    tiles.push({ label: "Duration", value: formatDuration(stats.durationMs) });
  if (stats.inputTokens + stats.outputTokens > 0) {
    tiles.push({
      label: "Tokens in / out",
      value: `${formatCount(stats.inputTokens)} / ${formatCount(stats.outputTokens)}`,
    });
  }
  for (const [label, count] of [
    ["Errors", stats.errors],
    ["Warnings", stats.warnings],
    ["Compactions", stats.compactions],
  ] as const) {
    if (count > 0) tiles.push({ label, value: String(count) });
  }
  return el(
    "div",
    "dr-metrics dr-chat-tiles",
    ...tiles.map((tile) =>
      el(
        "div",
        "dr-metric",
        el("span", undefined, tile.label),
        el("strong", undefined, tile.value),
        tile.note && el("span", "dr-tile-note", tile.note),
      ),
    ),
  );
}

/** Draws the muted lines under the tiles: turns per mode and model, the turns without diagnostics, the turns without a prompt and where settings recording starts. */
export function contextLines(report: ChatDiagnosticReport): ElementNode[] {
  const { stats, coverage } = report;
  const lines: ElementNode[] = [];
  const breakdown = [
    countsText("By mode", stats.byMode),
    countsText("By model", stats.byModel),
  ].filter((part) => part !== "");
  if (breakdown.length > 0) lines.push(el("p", "dr-meta", breakdown.join(" · ")));
  if (coverage.turnsWithoutDiagnostics.length > 0) {
    lines.push(el("p", "dr-meta", withoutDiagnosticsText(coverage.turnsWithoutDiagnostics)));
  }
  if (coverage.turnsWithoutPrompt.length > 0) {
    lines.push(el("p", "dr-meta", withoutPromptText(coverage.turnsWithoutPrompt)));
  }
  lines.push(el("p", "dr-meta", recordingText(coverage)));
  return lines;
}

function recordingText({ recordedFrom }: ChatCoverage): string {
  return recordedFrom === null
    ? "Settings history is not recorded for this chat"
    : `Settings are recorded from ${stampOf(recordedFrom)}`;
}

function countsText(label: string, counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  return entries.length === 0
    ? ""
    : `${label} ${entries.map(([key, n]) => `${key} ${n}`).join(", ")}`;
}

function withoutDiagnosticsText(turns: readonly number[]): string {
  const plural = turns.length > 1;
  return `${plural ? "Turns" : "Turn"} ${turnRanges(turns)} ${plural ? "have" : "has"} no diagnostics saved`;
}

function withoutPromptText(turns: readonly number[]): string {
  return `Prompt not recorded for ${turns.length > 1 ? "turns" : "turn"} ${turnRanges(turns)}`;
}

/** Collapses an ascending list of turn numbers into ranges such as `1–3, 5`. */
export function turnRanges(turns: readonly number[]): string {
  const parts: string[] = [];
  for (let start = 0; start < turns.length;) {
    let end = start;
    while (end + 1 < turns.length && turns[end + 1] === turns[end] + 1) end++;
    parts.push(end > start ? `${turns[start]}–${turns[end]}` : String(turns[start]));
    start = end + 1;
  }
  return parts.join(", ");
}

export function emptyChatNode(): ElementNode {
  return el("p", "dr-muted", "This chat has no messages.");
}
