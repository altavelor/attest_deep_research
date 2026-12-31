import { expect, it } from "vitest";
import {
  averageTokensPerSecond,
  cacheHitPercent,
  contextFillPercent,
  CONTEXT_CRIT,
  CONTEXT_WARN,
  liveOutputTokens,
  metricLevel,
  STEPS_CRIT,
  STEPS_WARN,
  streamedChars,
  tokensPerSecond,
} from "@core/chat/runMetricsMath";
import type { ChatDisplayMessage } from "@core/conversation";

it("estimates unreported output from assistant text and top-level reasoning", () => {
  const message: ChatDisplayMessage = {
    role: "assistant",
    content: "answer",
    createdAt: "2026-12-19T00:00:00Z",
    researchProgress: {
      phase: "streaming",
      disclosure: "auto",
      view: "expanded",
      reasoning: { phase: "streaming", segments: [] },
      checkpoints: [],
      chain: [
        { kind: "reasoning", segmentId: "r1", content: "thinking" },
        {
          kind: "tool-call",
          id: "t1",
          name: "sub_agent",
          label: "Sub-agent",
          status: "pending",
          children: [{ kind: "reasoning", segmentId: "child", content: "nested" }],
        },
      ],
    },
  };
  const chars = streamedChars(message);
  expect(chars).toBe(14);
  expect(streamedChars({ ...message, role: "user" })).toBe(0);
  expect(streamedChars({ ...message, researchProgress: undefined })).toBe(6);
  expect(streamedChars(undefined)).toBe(0);
  expect(liveOutputTokens({ exact: 20, chars, baselineChars: 5 })).toBe(23);
  expect(liveOutputTokens({ exact: 20, chars, baselineChars: 16 })).toBe(20);
  expect(liveOutputTokens({ exact: 20, chars: 2_000_000_001, baselineChars: 0 })).toBe(500_000_021);
  expect(liveOutputTokens({ exact: 20, chars: Number.POSITIVE_INFINITY, baselineChars: 0 })).toBe(
    20,
  );
  expect(liveOutputTokens({ exact: 20, chars, baselineChars: Number.NaN })).toBe(20);
  expect(liveOutputTokens({ exact: 20, chars, baselineChars: -3 })).toBe(20);
  expect(liveOutputTokens({ exact: Number.NaN, chars, baselineChars: 5 })).toBe(3);
  expect(liveOutputTokens({ exact: -5, chars, baselineChars: 5 })).toBe(3);
  expect(liveOutputTokens({ exact: Number.MAX_SAFE_INTEGER, chars, baselineChars: 5 })).toBe(
    Number.MAX_SAFE_INTEGER,
  );
});

it("requires finite samples and a long enough span with growth inside the rate window", () => {
  const history = [
    { at: 999, tokens: 0 },
    { at: 1_000, tokens: 4 },
    { at: 2_600, tokens: 18 },
    { at: 1_500, tokens: 10 },
    { at: 3_001, tokens: 99 },
  ];
  expect(tokensPerSecond(history, 3_000)).toBe(9);
  expect(tokensPerSecond(history, 3_000, 700)).toBeNull();
  expect(tokensPerSecond(history, Number.NaN)).toBeNull();
  expect(tokensPerSecond(history, 3_000, Number.POSITIVE_INFINITY)).toBeNull();
  expect(tokensPerSecond([...history, { at: Number.NaN, tokens: 21 }], 3_000)).toBeNull();
  expect(
    tokensPerSecond([...history, { at: 2_900, tokens: Number.POSITIVE_INFINITY }], 3_000),
  ).toBeNull();
  expect(
    tokensPerSecond(
      [
        { at: 0, tokens: 0 },
        { at: 250, tokens: Number.MAX_VALUE },
      ],
      250,
    ),
  ).toBeNull();
  expect(
    tokensPerSecond(
      [
        { at: 100, tokens: 2 },
        { at: 350, tokens: 3 },
      ],
      350,
    ),
  ).toBe(4);
  expect(
    tokensPerSecond(
      [
        { at: 101, tokens: 2 },
        { at: 350, tokens: 3 },
      ],
      350,
    ),
  ).toBeNull();
  expect(
    tokensPerSecond(
      [
        { at: 100, tokens: 3 },
        { at: 350, tokens: 3 },
      ],
      350,
    ),
  ).toBeNull();
});

it("leaves idle time before and after the growth out of the rate", () => {
  const history = [
    { at: 1_000, tokens: 5 },
    { at: 1_500, tokens: 5 },
    { at: 1_600, tokens: 5 },
    { at: 1_700, tokens: 15 },
    { at: 1_800, tokens: 25 },
    { at: 1_900, tokens: 35 },
    { at: 2_000, tokens: 35 },
    { at: 2_900, tokens: 35 },
  ];
  expect(tokensPerSecond(history, 3_000)).toBe(100);
});

it("weights each generating session equally even when their streaming spans differ", () => {
  const fast = [
    { at: 1_000, tokens: 10 },
    { at: 1_500, tokens: 60 },
  ];
  const slow = [
    { at: 1_200, tokens: 0 },
    { at: 2_200, tokens: 40 },
  ];
  expect(averageTokensPerSecond([fast, slow, []], 2_300)).toBe(70);
  expect(averageTokensPerSecond([[]], 2_300)).toBeNull();
});

it("rounds and clamps context and cache percentages while hiding unavailable usage", () => {
  const round = { round: 2, limit: 30, lastInputTokens: 55, lastOutputTokens: 20 };
  expect(contextFillPercent(round, 110)).toBe(68);
  expect(contextFillPercent(round, 50)).toBe(100);
  expect(contextFillPercent(round, 0)).toBeNull();
  expect(contextFillPercent(round, undefined)).toBeNull();
  expect(contextFillPercent(null, 110)).toBeNull();
  expect(contextFillPercent({ ...round, lastInputTokens: 0, lastOutputTokens: 0 }, 110)).toBeNull();
  expect(cacheHitPercent({ inputTokens: 60, cachedInputTokens: 20 })).toBe(33);
  expect(cacheHitPercent({ inputTokens: 50, cachedInputTokens: 60 })).toBe(100);
  expect(cacheHitPercent({ inputTokens: 60, cachedInputTokens: 0 })).toBeNull();
  expect(cacheHitPercent({ inputTokens: 0, cachedInputTokens: 20 })).toBeNull();
  expect(cacheHitPercent(null)).toBeNull();
  expect(contextFillPercent(round, Number.POSITIVE_INFINITY)).toBeNull();
  expect(contextFillPercent({ ...round, lastOutputTokens: Number.NaN }, 110)).toBeNull();
  expect(
    contextFillPercent(
      { ...round, lastInputTokens: Number.MAX_VALUE, lastOutputTokens: Number.MAX_VALUE },
      110,
    ),
  ).toBeNull();
  expect(
    cacheHitPercent({ inputTokens: Number.POSITIVE_INFINITY, cachedInputTokens: 20 }),
  ).toBeNull();
  expect(cacheHitPercent({ inputTokens: 60, cachedInputTokens: Number.NaN })).toBeNull();
  expect(cacheHitPercent({ inputTokens: 1, cachedInputTokens: Number.MAX_VALUE })).toBeNull();
});

it("uses inclusive context and steps warning and critical thresholds", () => {
  expect(metricLevel(0.79, CONTEXT_WARN, CONTEXT_CRIT)).toBe("normal");
  expect(metricLevel(0.8, CONTEXT_WARN, CONTEXT_CRIT)).toBe("warn");
  expect(metricLevel(0.94, CONTEXT_WARN, CONTEXT_CRIT)).toBe("warn");
  expect(metricLevel(0.95, CONTEXT_WARN, CONTEXT_CRIT)).toBe("crit");
  expect(metricLevel(23 / 30, STEPS_WARN, STEPS_CRIT)).toBe("normal");
  expect(metricLevel(24 / 30, STEPS_WARN, STEPS_CRIT)).toBe("warn");
  expect(metricLevel(28 / 30, STEPS_WARN, STEPS_CRIT)).toBe("warn");
  expect(metricLevel(29 / 30, STEPS_WARN, STEPS_CRIT)).toBe("crit");
});
