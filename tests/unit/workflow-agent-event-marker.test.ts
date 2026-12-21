import { expect, it, vi } from "vitest";

import { subAgentEventIcon } from "@apps/obsidian/ui/chat/subAgentEvents";
import { agentEventIconKey } from "@apps/obsidian/ui/chat/workflow/agentEventNodeRenderer";
import type { ParentTimelineEvent } from "@core/chat/subAgentPlacement";

vi.mock("@apps/obsidian/ui/chat/subAgentEvents", () => ({
  subAgentEventIcon: vi.fn(),
}));

it("maps sub-agent event icons to workflow icon keys and falls back to a dot", () => {
  const event: ParentTimelineEvent = {
    kind: "agent-notice",
    sequence: 1,
    notice: {
      kind: "created",
      eventKey: "notice:agent:created",
      description: "Agent created",
      createdAt: "2026-01-01T00:00:00.000Z",
      sessionId: "agent",
      runId: null,
      parentRunId: "parent",
      sequence: 1,
    },
  };
  const icons = [
    ["bot", "robot"],
    ["check", "check"],
    ["alert-triangle", "alert"],
    ["x", "failed"],
    ["layers", "layers"],
    ["unknown-icon", "dot"],
  ];

  for (const [name, key] of icons) {
    vi.mocked(subAgentEventIcon).mockReturnValue(name);
    expect(agentEventIconKey(event)).toBe(key);
  }
});
