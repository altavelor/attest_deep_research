import { SEVERITY_RANK } from "../attention";
import { ChatStats, RepeatedProblem, StreamItem, TurnItem } from "./types";
import type { ChatTurn } from "./turns";

const UNKNOWN = "unknown";

/** Sums the turns of the chat and counts its compactions and its turns per mode and per model. */
export function chatStats(turns: readonly TurnItem[], stream: readonly StreamItem[]): ChatStats {
  const total = (pick: (turn: TurnItem) => number) =>
    turns.reduce((sum, turn) => sum + pick(turn), 0);
  return {
    turns: turns.length,
    withDiagnostics: turns.filter((turn) => turn.flows.length > 0).length,
    durationMs: total((turn) => turn.durationMs),
    inputTokens: total((turn) => turn.inputTokens),
    outputTokens: total((turn) => turn.outputTokens),
    errors: total((turn) => turn.errors),
    warnings: total((turn) => turn.warnings),
    compactions: stream.filter((item) => item.kind === "compaction").length,
    byMode: countBy(turns, (turn) => turn.mode),
    byModel: countBy(turns, (turn) => turn.model),
  };
}

/**
 * Groups the problems of all runs by code and keeps those seen in two or more turns. Each keeps
 * the title of its first occurrence and its highest severity; errors come first, then the
 * problems seen in more turns.
 */
export function repeatedProblems(turns: readonly ChatTurn[]): RepeatedProblem[] {
  const groups = new Map<string, RepeatedProblem>();
  for (const { item: turn, attention } of turns) {
    for (const { code, title, severity } of attention) {
      const group = groups.get(code);
      if (!group) {
        groups.set(code, { code, title, severity, turns: [turn.number] });
        continue;
      }
      if (group.turns.at(-1) !== turn.number) group.turns.push(turn.number);
      if (SEVERITY_RANK[severity] < SEVERITY_RANK[group.severity]) group.severity = severity;
    }
  }
  return [...groups.values()]
    .filter((group) => group.turns.length > 1)
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.turns.length - a.turns.length,
    );
}

function countBy(
  turns: readonly TurnItem[],
  keyOf: (turn: TurnItem) => string | null,
): Record<string, number> {
  const counts = Object.create(null) as Record<string, number>;
  for (const turn of turns) {
    const key = keyOf(turn) ?? UNKNOWN;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
