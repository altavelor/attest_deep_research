import { describe, expect, it } from "vitest";

import { SUB_AGENT_TOOL } from "@core/agent/toolNames";
import { countTimelineSteps, type ChainItem } from "@core/conversation";

const call = (id: string, name: string, status: "complete" | "failed"): ChainItem => ({
  kind: "tool-call",
  id,
  name,
  label: name,
  status,
});

describe("countTimelineSteps", () => {
  it("counts reasoning and tool calls, and the failed calls among them, but not hidden rows or checkpoints", () => {
    const chain: ChainItem[] = [
      { kind: "reasoning", segmentId: "s1", content: "Plan" },
      { kind: "checkpoint", id: "c1", round: 1, content: "Summary", status: "complete" },
      call("a", "search_web", "complete"),
      call("b", "fetch_web_page", "failed"),
      call("c", SUB_AGENT_TOOL, "complete"),
      call("d", SUB_AGENT_TOOL, "failed"),
    ];

    expect(countTimelineSteps(chain)).toEqual({ steps: 4, failed: 2 });
    expect(countTimelineSteps([])).toEqual({ steps: 0, failed: 0 });
  });
});
