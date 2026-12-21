export interface RunRound {
  round: number;
  limit: number;
  lastInputTokens: number;
  lastOutputTokens: number;
}

export function nextRunRound(
  current: RunRound | null,
  event: { round: number; limit: number; inputTokens?: number; outputTokens?: number },
): RunRound {
  return {
    round: event.round,
    limit: event.limit,
    lastInputTokens: event.inputTokens ?? current?.lastInputTokens ?? 0,
    lastOutputTokens: event.outputTokens ?? current?.lastOutputTokens ?? 0,
  };
}
