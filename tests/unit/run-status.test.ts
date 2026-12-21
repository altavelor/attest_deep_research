import { describe, expect, it } from "vitest";
import {
  chainRunSignals,
  runStateOf,
  type RunState,
  type RunStateInput,
} from "@core/chat/runStatus";
import type { AssistantResearchProgress, ChainItem } from "@core/conversation";

const running: RunStateInput = {
  status: "running",
  finalizing: false,
  hasAnswerText: false,
  silentMs: 0,
};

describe("runStateOf", () => {
  it("uses the session outcome even when a tool is still pending", () => {
    const outcomes: Array<[RunStateInput["status"], number | undefined, RunState]> = [
      ["completed", 20_600, { kind: "done", label: null, detail: { kind: "elapsed", ms: 20_600 } }],
      [
        "interrupted",
        4_000,
        { kind: "stopped", label: null, detail: { kind: "elapsed", ms: 4_000 } },
      ],
      ["interrupted", undefined, { kind: "stopped", label: null, detail: null }],
      ["failed", 4_000, { kind: "failed", label: null, detail: null }],
      ["idle", 4_000, { kind: "idle", label: null, detail: null }],
    ];
    for (const [status, elapsedMs, expected] of outcomes) {
      expect(
        runStateOf({ ...running, status, elapsedMs, pendingTool: { name: "search_web" } }),
      ).toEqual(expected);
    }
  });

  it("prioritizes the current activity, pending tools, finalizing, silence, failure, and answer text", () => {
    const pendingFetch = {
      name: "fetch_web_page",
      args: { resultIds: ["r1", "r2"], urls: ["https://example.com"] },
    };
    const lateFailure = { silentMs: 3_000, lastToolFailed: "search_web", hasAnswerText: true };
    const transitions: Array<[Partial<RunStateInput>, RunState]> = [
      [
        {
          ...lateFailure,
          activityText: "Checking references",
          pendingTool: pendingFetch,
          finalizing: true,
        },
        { kind: "running", label: null, detail: { kind: "text", text: "Checking references" } },
      ],
      [
        { ...lateFailure, pendingTool: pendingFetch, finalizing: true, silentMs: 5_000 },
        { kind: "running", label: "fetching", detail: { kind: "pages", count: 3 } },
      ],
      [
        {
          pendingTool: {
            name: "load_web_pages",
            args: { resultIds: "invalid", urls: ["https://example.com"] },
          },
        },
        { kind: "running", label: "fetching", detail: { kind: "pages", count: 1 } },
      ],
      [
        {
          pendingTool: { name: "search_web", args: { queries: ["one", "two"], query: "ignored" } },
        },
        { kind: "running", label: "searching", detail: { kind: "queries", count: 2 } },
      ],
      [
        { pendingTool: { name: "search_web", args: { query: "one" } } },
        { kind: "running", label: "searching", detail: { kind: "queries", count: 1 } },
      ],
      [
        { pendingTool: { name: "search_web", args: { query: 12 } } },
        { kind: "running", label: "searching", detail: null },
      ],
      [
        { pendingTool: { name: "search_index", args: { query: "one" } } },
        { kind: "running", label: "searching", detail: null },
      ],
      [{ pendingTool: { name: "read_note" } }, { kind: "running", label: "working", detail: null }],
      [
        { ...lateFailure, finalizing: true },
        { kind: "running", label: "finalizing", detail: null },
      ],
      [lateFailure, { kind: "waiting", label: null, detail: { kind: "silent", count: 3 } }],
      [{ silentMs: 3_999 }, { kind: "waiting", label: null, detail: { kind: "silent", count: 3 } }],
      [
        { ...lateFailure, silentMs: 2_999 },
        { kind: "toolFailed", label: null, tool: "search_web", detail: null },
      ],
      [
        { status: "stopping", hasAnswerText: true },
        { kind: "running", label: "writing", detail: null },
      ],
      [
        { status: "queued", silentMs: 5_000 },
        { kind: "running", label: "thinking", detail: null },
      ],
    ];
    for (const [input, expected] of transitions) {
      expect(runStateOf({ ...running, ...input })).toEqual(expected);
    }
  });
});

it("reports only the last top-level tool state and checks finalizing checkpoints independently", () => {
  const args = { query: "one" };
  const pending: ChainItem = {
    kind: "tool-call",
    id: "t1",
    name: "search_web",
    label: "Search",
    status: "pending",
    args,
  };
  const failed: ChainItem = { ...pending, status: "failed" };
  const progress: AssistantResearchProgress = {
    phase: "streaming",
    disclosure: "auto",
    view: "expanded",
    reasoning: { phase: "streaming", segments: [] },
    checkpoints: [],
    chain: [pending],
  };
  expect(chainRunSignals(progress)).toEqual({
    pendingTool: { name: "search_web", args },
    finalizing: false,
  });
  expect(chainRunSignals({ ...progress, chain: [failed] })).toEqual({
    lastToolFailed: "search_web",
    finalizing: false,
  });
  expect(
    chainRunSignals({
      ...progress,
      chain: [failed, { kind: "reasoning", segmentId: "r1", content: "Checking" }],
      checkpoints: [{ id: "c1", status: "finalizing", round: 1, content: "Answer" }],
    }),
  ).toEqual({ finalizing: true });
  expect(
    chainRunSignals({
      ...progress,
      chain: [{ ...pending, status: "complete", children: [pending, failed] }],
    }),
  ).toEqual({ finalizing: false });
  expect(chainRunSignals(undefined)).toEqual({ finalizing: false });
});
