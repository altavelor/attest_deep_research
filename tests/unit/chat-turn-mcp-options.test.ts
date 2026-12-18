import { describe, expect, it } from "vitest";

import { turnMcpOptions } from "@apps/obsidian/composition/chatSessionFactory";
import type { McpServerProfile, McpServerRole } from "@core/mcp";
import { mcpProfileWithTools } from "../support/mcpProfiles";

function profile(
  id: string,
  role: McpServerRole,
  embedResults: boolean,
  extra: Partial<McpServerProfile> = {},
): McpServerProfile {
  return { ...mcpProfileWithTools(id, id, ["find"]), role, embedResults, ...extra };
}

describe("MCP options of a chat turn", () => {
  it("offers the pages of the chat to a turn with a source server and embeds when any source asks to", () => {
    const options = (profiles: McpServerProfile[], overrides?: Record<string, boolean>) =>
      turnMcpOptions(
        { profiles: () => profiles, desktop: true },
        {
          chatModelProfileId: "model",
          searchMode: "indexOnly",
          ...(overrides ? { mcpServerOverrides: overrides } : {}),
        },
      );
    const skillOnly = profile("skill", "web-search", true, {
      catalog: {
        ...mcpProfileWithTools("skill", "skill", [], {
          prompts: [{ name: "triage", arguments: [] }],
        }).catalog!,
      },
    });

    expect(options([profile("web", "web-search", true), profile("db", "database", false)])).toEqual(
      { indexOptional: true, mcpSources: { embed: true } },
    );
    expect(
      options([profile("web", "web-search", false), profile("db", "database", false)]),
    ).toEqual({ indexOptional: true, mcpSources: { embed: false } });
    expect(options([profile("act", "actions", true), skillOnly])).toEqual({ indexOptional: true });
    expect(options([profile("web", "web-search", true)], { web: false })).toEqual({
      indexOptional: false,
    });
  });
});
