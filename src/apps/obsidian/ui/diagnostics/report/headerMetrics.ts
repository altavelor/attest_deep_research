import { DeepResearchDiagnostics } from "@core/diagnostics";
import { attentionItems } from "./attention";
import { SummaryMetric, formatCount, formatDuration } from "./format";
import { recordsOf, textOf } from "./rowReaders";
import { TotalTokens, totalTokens } from "./totals";
import { RunFlow } from "./types";

const SUB_AGENT_RUNNER = /^sub-agent (.+)$/;
const UNKNOWN_SESSION = "unknown";

/** Headline metrics for the header strip; each metric appears only when the report holds its data. */
export function headerMetrics(report: RunFlow): SummaryMetric[] {
  const metrics: SummaryMetric[] = [];
  const durationMs = report.stats?.durationMs ?? 0;
  if (durationMs > 0) metrics.push({ label: "Duration", value: formatDuration(durationMs) });
  const tokens = totalTokens(report);
  if (tokens) metrics.push(...totalTokensMetric(tokens));
  metrics.push(...severityMetrics(report));
  if (tokens) metrics.push(...cachedInputMetrics(tokens));
  metrics.push(...thinkingMetrics(report), ...deepResearchMetrics(report.deepResearch));
  const usedTokens = report.preflight?.context?.budget?.usedTokens ?? 0;
  if (usedTokens > 0) metrics.push({ label: "Context tokens", value: formatCount(usedTokens) });
  return metrics;
}

function totalTokensMetric(tokens: TotalTokens): SummaryMetric[] {
  const parts = [tokens.inputTokens, tokens.outputTokens];
  const mainLoop = tokens.source !== "reasoning";
  if (tokens.reasoningTokens !== undefined && !mainLoop) parts.push(tokens.reasoningTokens);
  const metrics = [{ label: "Total tokens", value: parts.map(formatCount).join(" / ") }];
  if (tokens.reasoningTokens && mainLoop) {
    metrics.push({
      label: "Reasoning tokens (main loop)",
      value: formatCount(tokens.reasoningTokens),
    });
  }
  return metrics;
}

function cachedInputMetrics(tokens: TotalTokens): SummaryMetric[] {
  const cached = tokens.cachedInputTokens;
  const base = tokens.mainLoopInputTokens ?? tokens.inputTokens;
  if (cached === undefined || base <= 0) return [];
  const share = Math.round((cached / base) * 100);
  const label =
    tokens.mainLoopInputTokens === undefined
      ? "Cached input tokens"
      : "Cached input tokens (main loop)";
  return [{ label, value: `${formatCount(cached)} (${share}%)` }];
}

function thinkingMetrics(report: RunFlow): SummaryMetric[] {
  const loop = report.reasoning?.thinkingLoop;
  if (!loop) return [];
  const metrics: SummaryMetric[] = [
    {
      label: "Rounds",
      value: loop.budgets
        ? `${loop.totalRounds} / ${loop.budgets.maxRounds}`
        : String(loop.totalRounds),
    },
    {
      label: "Tool calls",
      value:
        loop.duplicateCalls > 0
          ? `${loop.totalCalls} (${loop.duplicateCalls} dup)`
          : String(loop.totalCalls),
    },
  ];
  if (loop.budgets) {
    metrics.push({
      label: "Result chars",
      value: `${formatCount(loop.budgets.usedResultChars)} / ${formatCount(loop.budgets.maxResultChars)}`,
    });
  }
  if (loop.contextAging) {
    const { results, savedChars } = loop.contextAging;
    metrics.push({
      label: "Context aging",
      value: `${results} results, ${formatCount(savedChars)} chars saved`,
    });
  }
  return metrics;
}

function deepResearchMetrics(
  research: DeepResearchDiagnostics | null | undefined,
): SummaryMetric[] {
  const works = recordsOf(research?.works);
  const gathers = works.filter((work) => work.kind === "gather");
  const metrics: SummaryMetric[] = [];
  if (gathers.length > 0) {
    const completed = gathers.filter((work) => work.state === "completed").length;
    metrics.push({ label: "Branches", value: `${completed} / ${gathers.length}` });
  }
  const sessions = new Set<string>();
  for (const work of works) {
    const id = SUB_AGENT_RUNNER.exec(textOf(work.runner) ?? "")?.[1];
    if (id && id !== UNKNOWN_SESSION) sessions.add(id);
  }
  if (sessions.size > 0) metrics.push({ label: "Sessions", value: String(sessions.size) });
  const recorded = works
    .flatMap((work) => recordsOf(work.runs))
    .map((run) => run.searches)
    .filter((searches): searches is number => typeof searches === "number");
  if (recorded.length > 0) {
    metrics.push({ label: "Searches", value: String(recorded.reduce((a, b) => a + b, 0)) });
  }
  return metrics;
}

function severityMetrics(report: RunFlow): SummaryMetric[] {
  const items = attentionItems(report);
  const metrics: SummaryMetric[] = [];
  for (const [severity, label] of [
    ["error", "Errors"],
    ["warning", "Warnings"],
  ] as const) {
    const count = items.filter((item) => item.severity === severity).length;
    if (count > 0) metrics.push({ label, value: String(count) });
  }
  return metrics;
}
