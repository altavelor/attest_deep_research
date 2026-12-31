import type { ChatDisplayMessage } from "@core/conversation";
import { estimateTextTokensFromLength } from "@core/research/prompts";
import type { RunRound } from "./runRound";

export interface RateSample {
  at: number;
  tokens: number;
}

export type MetricLevel = "normal" | "warn" | "crit";

export const CONTEXT_WARN = 0.8;
export const CONTEXT_CRIT = 0.95;
export const STEPS_WARN = 0.8;
export const STEPS_CRIT = 0.96;

export function streamedChars(message: ChatDisplayMessage | undefined): number {
  if (message?.role !== "assistant") return 0;
  let chars = message.content.length;
  for (const item of message.researchProgress?.chain ?? []) {
    if (item.kind === "reasoning") chars += item.content.length;
  }
  return chars;
}

export function liveOutputTokens(input: {
  exact: number;
  chars: number;
  baselineChars: number;
}): number {
  const { exact, chars, baselineChars } = input;
  const reportedTokens = isNonnegativeSafeInteger(exact) ? exact : 0;
  if (!isNonnegativeSafeInteger(chars) || !isNonnegativeSafeInteger(baselineChars)) {
    return reportedTokens;
  }
  const newChars = Math.max(0, chars - baselineChars);
  return Math.min(Number.MAX_SAFE_INTEGER, reportedTokens + estimateTextTokensFromLength(newChars));
}

/**
 * Returns the generation speed over the recent window, measured only from the sample before the
 * first token growth to the last sample that grew. Idle time before and after the growth, such as
 * a tool call or a wait for the model, is left out, so a pause does not lower the rate. Returns
 * null when no span of at least 250 ms with growth is available.
 */
export function tokensPerSecond(
  samples: readonly RateSample[],
  now: number,
  windowMs = 2000,
): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(windowMs)) return null;
  const cutoff = now - windowMs;
  const inWindow: RateSample[] = [];
  for (const sample of samples) {
    if (!Number.isFinite(sample.at) || !Number.isFinite(sample.tokens)) return null;
    if (sample.at >= cutoff && sample.at <= now) inWindow.push(sample);
  }
  inWindow.sort((a, b) => a.at - b.at);
  let first = -1;
  let last = -1;
  for (let index = 1; index < inWindow.length; index++) {
    const previous = inWindow[index - 1];
    const current = inWindow[index];
    if (!previous || !current || current.tokens <= previous.tokens) continue;
    if (first < 0) first = index;
    last = index;
  }
  const start = inWindow[first - 1];
  const end = inWindow[last];
  if (first < 0 || !start || !end) return null;
  const span = end.at - start.at;
  const growth = end.tokens - start.tokens;
  if (!Number.isFinite(span) || span < 250 || growth <= 0) return null;
  const rate = Math.round((growth / span) * 1000);
  return Number.isFinite(rate) ? rate : null;
}

/** Gives each session with a measurable recent rate equal weight. */
export function averageTokensPerSecond(
  sessions: Iterable<readonly RateSample[]>,
  now: number,
): number | null {
  let total = 0;
  let count = 0;
  for (const samples of sessions) {
    const rate = tokensPerSecond(samples, now);
    if (rate === null) continue;
    total += rate;
    count += 1;
  }
  return count > 0 ? total / count : null;
}

export function contextFillPercent(
  round: RunRound | null,
  limitTokens: number | null | undefined,
): number | null {
  if (!round || !limitTokens || limitTokens < 0) return null;
  const tokens = round.lastInputTokens + round.lastOutputTokens;
  return tokens === 0 ? null : clampedPercent(tokens, limitTokens);
}

export function cacheHitPercent(
  metrics: { inputTokens: number; cachedInputTokens: number } | null,
): number | null {
  if (!metrics || metrics.inputTokens <= 0 || metrics.cachedInputTokens <= 0) return null;
  return clampedPercent(metrics.cachedInputTokens, metrics.inputTokens);
}

export function metricLevel(ratio: number, warnAt: number, critAt: number): MetricLevel {
  if (ratio >= critAt) return "crit";
  if (ratio >= warnAt) return "warn";
  return "normal";
}

function isNonnegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function clampedPercent(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  const percent = Math.round((100 * numerator) / denominator);
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : null;
}
