import { describe, expect, it } from "vitest";

import {
  MCP_SCHEMA_JSON_CHARS,
  MCP_SERVER_ROLES,
  MCP_USAGE_CHARS,
  isInsecureMcpUrl,
  mcpRoleIsSource,
  mcpSecretValues,
  readMcpCatalogSnapshot,
  readMcpServerProfiles,
  redactMcpSecrets,
  redactMcpServerProfile,
  type McpServerProfile,
} from "@core/mcp";

function httpProfile(id: string, url = "https://tracker.example/mcp"): Record<string, unknown> {
  return {
    id,
    name: `Server ${id}`,
    enabledByDefault: true,
    transport: { kind: "streamable-http", url, headers: [] },
    toolApproval: "allow-all",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function stdioProfile(): McpServerProfile {
  const [profile] = readMcpServerProfiles([
    {
      id: "fs",
      name: "Files",
      transport: {
        kind: "stdio",
        command: "npx",
        args: ["-y", "fs-mcp"],
        env: [
          { name: "GITHUB_PAT", value: "ghp_secretvalue", secret: true },
          { name: "LOG_LEVEL", value: "debug", secret: false },
        ],
      },
    },
  ]);
  return profile;
}

function catalog(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    protocolVersion: "2025-11-25",
    serverInfo: { name: "tracker" },
    supports: { tools: true, prompts: false, resources: false },
    tools: [],
    prompts: [],
    resources: [],
    truncated: false,
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("MCP server profiles", () => {
  it("drops each malformed record on its own and keeps the valid one", () => {
    const profiles = readMcpServerProfiles([
      httpProfile("a"),
      { ...httpProfile("b"), transport: { kind: "sse", url: "https://x.example" } },
      httpProfile("c", "ftp://x"),
      httpProfile("a"),
      null,
    ]);

    expect(profiles.map((profile) => profile.id)).toEqual(["a"]);
  });

  it("falls back to asking and to non-secret values for unknown flags", () => {
    const [profile] = readMcpServerProfiles([
      {
        ...httpProfile("a"),
        toolApproval: "x",
        transport: {
          kind: "streamable-http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "X-Key", value: "abcd", secret: "yes" }],
        },
      },
    ]);

    expect(profile.toolApproval).toBe("ask");
    expect(profile.transport).toMatchObject({ headers: [{ name: "X-Key", secret: false }] });
  });

  it("reads a missing or unknown role as actions and keeps a known one", () => {
    const roles = readMcpServerProfiles([
      httpProfile("a"),
      { ...httpProfile("b"), role: "admin" },
      { ...httpProfile("c"), role: "database" },
    ]).map((profile) => profile.role);

    expect(roles).toEqual(["actions", "actions", "database"]);
    expect(MCP_SERVER_ROLES.filter(mcpRoleIsSource)).toEqual(["web-search", "database"]);
  });

  it("reads a missing consent to embed results by role and keeps a stored one", () => {
    const consents = readMcpServerProfiles([
      { ...httpProfile("a"), role: "web-search" },
      { ...httpProfile("b"), role: "database" },
      { ...httpProfile("c"), role: "web-search", embedResults: false },
      { ...httpProfile("d"), role: "database", embedResults: true },
      { ...httpProfile("e"), role: "web-search", embedResults: "yes" },
    ]).map((profile) => profile.embedResults);

    expect(consents).toEqual([true, false, false, true, true]);
  });

  it("cuts the usage text past its limit and reads a non-string as empty", () => {
    const atLimit = "u".repeat(MCP_USAGE_CHARS);
    const usages = readMcpServerProfiles([
      { ...httpProfile("a"), usage: atLimit },
      { ...httpProfile("b"), usage: `${atLimit}x` },
      { ...httpProfile("c"), usage: { text: "search" } },
    ]).map((profile) => profile.usage);

    expect(usages).toEqual([atLimit, atLimit, ""]);
  });

  it("masks values by their secret flag rather than by the variable name", () => {
    const redacted = redactMcpServerProfile({
      ...stdioProfile(),
      lastCheckError: { code: "c", message: "bad ghp_secretvalue", at: "" },
    });
    const [http] = readMcpServerProfiles([
      httpProfile("h", "https://user:pw@tracker.example/mcp?key=1#token=2"),
    ]);

    expect(redacted.transport).toMatchObject({
      env: [
        { name: "GITHUB_PAT", value: "[redacted]" },
        { name: "LOG_LEVEL", value: "debug" },
      ],
    });
    expect(redacted.lastCheckError?.message).toBe("bad [redacted]");
    expect(redactMcpServerProfile(http).transport).toMatchObject({
      url: "https://tracker.example/mcp",
    });
  });

  it("removes a secret from error text but leaves a secret shorter than four characters", () => {
    const secrets = [...mcpSecretValues(stdioProfile()), "abc"];

    expect(redactMcpSecrets("token ghp_secretvalue rejected by abc", secrets)).toBe(
      "token [redacted] rejected by abc",
    );
    const [http] = readMcpServerProfiles([
      {
        ...httpProfile("h"),
        transport: {
          kind: "streamable-http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "Bearer tok_abcdef", secret: true }],
        },
      },
    ]);
    expect(redactMcpSecrets("echo tok_abcdef", mcpSecretValues(http))).toBe("echo [redacted]");
    const withUrlToken: McpServerProfile = {
      ...http,
      transport: {
        kind: "streamable-http",
        url: "https://user:pw_secret@h.example/mcp?api_key=key_12345&v=1",
        headers: [],
      },
    };
    expect(redactMcpSecrets("bad key_12345 for pw_secret", mcpSecretValues(withUrlToken))).toBe(
      "bad [redacted] for [redacted]",
    );
  });

  it("drops a catalog item without a name and replaces an oversized schema", () => {
    const snapshot = readMcpCatalogSnapshot(
      catalog({
        tools: [
          { title: "Nameless" },
          {
            name: "search_issues",
            inputSchema: { type: "object", description: "x".repeat(MCP_SCHEMA_JSON_CHARS) },
          },
        ],
      }),
    );

    expect(snapshot?.tools).toEqual([
      {
        name: "search_issues",
        inputSchema: { type: "object" },
        readOnlyHint: false,
        destructiveHint: false,
      },
    ]);
  });

  it("replaces a schema nested too deeply to serialise and keeps its neighbours", () => {
    let schema: Record<string, unknown> = { type: "object" };
    for (let depth = 0; depth < 100_000; depth += 1) schema = { items: schema };
    let nested: Record<string, unknown> = { type: "object" };
    for (let depth = 0; depth < 100; depth += 1) nested = { items: nested };
    const [profile] = readMcpServerProfiles([
      {
        ...httpProfile("a"),
        catalog: catalog({
          tools: [
            { name: "deep", inputSchema: schema },
            { name: "nested", inputSchema: nested },
            { name: "flat", inputSchema: { type: "object", required: ["q"] } },
          ],
        }),
      },
    ]);

    expect(profile.catalog?.tools.map((tool) => [tool.name, tool.inputSchema])).toEqual([
      ["deep", { type: "object" }],
      ["nested", { type: "object" }],
      ["flat", { type: "object", required: ["q"] }],
    ]);
  });

  it("treats plain http as insecure only for a host other than this machine", () => {
    expect(isInsecureMcpUrl("http://example.org")).toBe(true);
    expect(isInsecureMcpUrl("http://localhost:3000")).toBe(false);
    expect(isInsecureMcpUrl("https://example.org")).toBe(false);
    expect(isInsecureMcpUrl("http://localhost.evil.com")).toBe(true);
    expect(isInsecureMcpUrl("http://user@127.0.0.1.evil.com")).toBe(true);
  });
});
