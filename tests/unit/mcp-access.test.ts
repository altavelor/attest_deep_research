import { describe, expect, it } from "vitest";

import {
  describeMcpSchema,
  emptyMcpModelAccess,
  isMcpItemAllowed,
  mcpTransportFingerprint,
  pruneMcpModelAccess,
  readMcpCatalogSnapshot,
  readMcpServerProfiles,
  setAllMcpItemsAllowed,
  setMcpItemAllowed,
  summarizeMcpAccess,
  type McpCatalogSnapshot,
} from "@core/mcp";

function catalog(): McpCatalogSnapshot {
  return readMcpCatalogSnapshot({
    protocolVersion: "2025-11-25",
    serverInfo: { name: "tracker" },
    supports: { tools: true, prompts: true, resources: true },
    tools: [{ name: "search_issues" }, { name: "delete_issue" }],
    prompts: [{ name: "triage_bug" }],
    resources: [
      { uri: "tracker://docs/labels.md", name: "labels" },
      { uri: "tracker://exports/team.json", name: "team" },
    ],
    checkedAt: "2026-01-01T00:00:00.000Z",
  })!;
}

describe("MCP model access", () => {
  it("denies and allows one key without repeating it", () => {
    const denied = setMcpItemAllowed(
      setMcpItemAllowed(emptyMcpModelAccess(), "tool", "delete_issue", false),
      "tool",
      "delete_issue",
      false,
    );

    expect(denied.deniedTools).toEqual(["delete_issue"]);
    expect(isMcpItemAllowed(denied, "tool", "delete_issue")).toBe(false);
    expect(isMcpItemAllowed(denied, "tool", "search_issues")).toBe(true);
    expect(setMcpItemAllowed(denied, "tool", "delete_issue", true).deniedTools).toEqual([]);
  });

  it("denies every key of one kind and leaves the other kinds alone", () => {
    const access = { ...emptyMcpModelAccess(), deniedPrompts: ["triage_bug"] };

    const denied = setAllMcpItemsAllowed(access, "tool", ["search_issues", "delete_issue"], false);

    expect(denied).toEqual({
      deniedTools: ["search_issues", "delete_issue"],
      deniedPrompts: ["triage_bug"],
      deniedResources: [],
    });
    expect(access.deniedTools).toEqual([]);
  });

  it("prunes keys the catalog no longer lists for the same kind", () => {
    const access = {
      deniedTools: ["delete_issue", "gone_tool", "triage_bug"],
      deniedPrompts: ["triage_bug"],
      deniedResources: ["labels", "tracker://exports/team.json"],
    };

    expect(pruneMcpModelAccess(access, catalog())).toEqual({
      deniedTools: ["delete_issue"],
      deniedPrompts: ["triage_bug"],
      deniedResources: ["tracker://exports/team.json"],
    });
  });

  it("counts allowed items per kind and keys resources by URI", () => {
    const [profile] = readMcpServerProfiles([
      {
        id: "mcp",
        name: "Tracker",
        transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
        modelAccess: { deniedTools: ["delete_issue"], deniedResources: ["labels"] },
        catalog: catalog(),
      },
    ]);

    expect(summarizeMcpAccess(profile)).toEqual({
      tool: { allowed: 1, total: 2 },
      prompt: { allowed: 1, total: 1 },
      resource: { allowed: 2, total: 2 },
    });
  });

  it("fingerprints the URL of a transport but not its header values", () => {
    const transport = (url: string, token: string) => ({
      kind: "streamable-http" as const,
      url,
      headers: [{ name: "Authorization", value: token, secret: true }],
    });
    const base = mcpTransportFingerprint(transport("https://a.example/mcp", "one"));

    expect(mcpTransportFingerprint(transport("https://a.example/mcp", "two"))).toBe(base);
    expect(mcpTransportFingerprint(transport("https://b.example/mcp", "one"))).not.toBe(base);
  });

  it("describes only the top-level properties of an untrusted schema", () => {
    expect(
      describeMcpSchema({
        type: "object",
        required: ["query", 7],
        properties: {
          query: { type: "string", description: "Search text" },
          status: { type: "string", enum: ["open", "done"] },
          limit: { type: ["integer", "null"] },
          filter: { properties: { deep: { type: "string" } } },
          raw: "not a schema",
        },
      }),
    ).toEqual([
      { name: "query", type: "string", required: true, description: "Search text" },
      { name: "status", type: "enum", required: false },
      { name: "limit", type: "integer", required: false },
      { name: "filter", type: "any", required: false },
      { name: "raw", type: "any", required: false },
    ]);
    expect(describeMcpSchema({ type: "object" })).toEqual([]);
  });
});
