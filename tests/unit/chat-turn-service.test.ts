import { describe, expect, it, vi } from "vitest";

import { createChatTurnService } from "@apps/obsidian/composition/chatTurnService";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { createResearchService } from "@apps/obsidian/composition/factories";

vi.mock("@apps/obsidian/composition/factories", () => ({ createResearchService: vi.fn() }));

const context = {
  getSettings: () => ({
    webIndex: { enabled: true },
    chatModelProfiles: [
      { id: "tools", capabilities: { toolCalling: { formatDefault: { calls: true } } } },
    ],
  }),
} as unknown as CompositionContext;

describe("the research service of a chat turn", () => {
  it("reads pages through the index at a depth that skips it only when an MCP source is offered", async () => {
    const compose = (options: { indexOptional: boolean; mcpSources?: { embed: boolean } }) =>
      createChatTurnService(
        context,
        "tools",
        undefined,
        "indexOnly",
        "chat",
        new AbortController().signal,
        { mode: "thinking", thinkingLevel: "conservative" },
        options,
      );

    await compose({ indexOptional: true });
    await compose({ indexOptional: true, mcpSources: { embed: false } });

    const turns = vi.mocked(createResearchService).mock.calls.map((call) => [call[5], call[6]]);
    expect(turns).toEqual([
      ["direct", { indexOptional: true }],
      ["indexed", { indexOptional: true, mcpSources: { embed: false } }],
    ]);
  });
});
