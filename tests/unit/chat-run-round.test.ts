import { describe, expect, it } from "vitest";
import { nextRunRound } from "@core/chat/runRound";

describe("nextRunRound", () => {
  it("keeps completed usage through a start and replaces it even with zero usage", () => {
    const start = nextRunRound(null, { round: 1, limit: 30 });
    expect(start).toEqual({ round: 1, limit: 30, lastInputTokens: 0, lastOutputTokens: 0 });

    const end = nextRunRound(start, { round: 1, limit: 30, inputTokens: 15, outputTokens: 3 });
    expect(end).toEqual({ round: 1, limit: 30, lastInputTokens: 15, lastOutputTokens: 3 });

    const nextStart = nextRunRound(end, { round: 2, limit: 31 });
    expect(nextStart).toEqual({ round: 2, limit: 31, lastInputTokens: 15, lastOutputTokens: 3 });

    const unknown = nextRunRound(nextStart, {
      round: 2,
      limit: 31,
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(unknown).toEqual({ round: 2, limit: 31, lastInputTokens: 0, lastOutputTokens: 0 });
  });
});
