import * as toolNames from "@core/agent/toolNames";
import {
  buildMcpOffer,
  chatOffersMcpTools,
  MCP_TOOL_DESCRIPTION_CHARS,
  mcpServiceToolName,
  type ChatMcpServer,
  type McpServerProfile,
} from "@core/mcp";
import { mcpProfileWithTools } from "../support/mcpProfiles";

function chat(profile: McpServerProfile, enabled = true): ChatMcpServer {
  return { profile, enabled, overridden: false };
}

function names(servers: ChatMcpServer[], desktop = true): string[] {
  return buildMcpOffer(servers, { desktop }).tools.map((tool) => tool.name);
}

describe("MCP tool offer", () => {
  it("leaves out servers that are off, failed, stale, unreachable or unconfirmed here and denied tools", () => {
    const base = mcpProfileWithTools("a", "Alpha", ["read", "write"]);
    const stdio: McpServerProfile = {
      ...base,
      transport: { kind: "stdio", command: "srv", args: [], env: [] },
    };
    const cases: [ChatMcpServer, boolean][] = [
      [chat(base, false), true],
      [chat({ ...base, lastCheckError: { code: "x", message: "x", at: "t" } }), true],
      [chat({ ...base, catalogStale: true }), true],
      [chat(stdio), false],
    ];
    for (const [server, desktop] of cases) expect(names([server], desktop)).toEqual([]);
    const unconfirmed = { desktop: true, launchAllowed: () => false };
    expect(buildMcpOffer([chat(stdio)], unconfirmed).tools).toEqual([]);
    expect(buildMcpOffer([chat(base)], unconfirmed).tools).toHaveLength(2);
    expect(names([chat(stdio)])).toEqual(["mcp_alpha_read", "mcp_alpha_write"]);
    const denied = { ...base, modelAccess: { ...base.modelAccess, deniedTools: ["write"] } };
    expect(names([chat(denied)])).toEqual(["mcp_alpha_read"]);
  });

  it("says a chat offers MCP tools only when an enabled server has an allowed one", () => {
    const profile = mcpProfileWithTools("a", "Alpha", ["read", "write"]);
    const denying = (deniedTools: string[]) => [
      chat({ ...profile, modelAccess: { ...profile.modelAccess, deniedTools } }),
    ];
    expect(chatOffersMcpTools(denying(["read", "write"]), { desktop: true })).toBe(false);
    expect(chatOffersMcpTools(denying(["write"]), { desktop: true })).toBe(true);
  });

  it("keeps a 64-character name, clips a longer one and names a non-latin server", () => {
    const fits = "t".repeat(64 - "mcp_server_".length);
    expect(names([chat(mcpProfileWithTools("a", "Трекер задач", [fits, `${fits}xy`]))])).toEqual([
      `mcp_server_${fits}`,
      `mcp_server_${fits.slice(0, -2)}_2`,
    ]);
  });

  it("gives servers with the same slug and tool distinct names", () => {
    const first = chat(mcpProfileWithTools("a", "Сервер", ["x"]));
    const second = chat(mcpProfileWithTools("b", "Сервер", ["x"]));
    expect(names([first, second])).toEqual(["mcp_server_x", "mcp_server_2_x"]);
  });

  it("reveals hidden characters in the description a server gives a tool and keeps its line breaks", () => {
    const profile = mcpProfileWithTools("a", "Alpha", [
      { name: "read", description: "Reads\u{E0041}\nrows" },
    ]);

    expect(
      buildMcpOffer([chat(profile)], { desktop: true }).tools[0]!.definition.function,
    ).toMatchObject({
      description: "[Alpha] Reads\\u{E0041}\nrows",
    });
  });

  it("offers at most 64 tools and counts the rest", () => {
    const tools = Array.from({ length: 65 }, (_, index) => `t${index}`);
    const offer = buildMcpOffer([chat(mcpProfileWithTools("a", "A", tools))], { desktop: true });
    expect([offer.tools.length, offer.omitted]).toEqual([64, 1]);
  });

  it("offers allowed skills through use_skill after the server's tools, revealed and clipped", () => {
    const hidden = "tri\u202Eage";
    const profile = mcpProfileWithTools("a", "Alpha", ["use_skill"], {
      prompts: [
        { name: hidden, description: "d".repeat(3_000), arguments: [] },
        {
          name: "plan",
          arguments: [
            { name: "goal", required: true },
            { name: "tone", required: false },
          ],
        },
        { name: "secret", arguments: [] },
        { name: "k".repeat(1_001), arguments: [] },
        ...Array.from({ length: 30 }, (_, i) => ({
          name: `p${i}`,
          description: "x".repeat(150),
          arguments: [],
        })),
      ],
    });
    const denied = {
      ...profile,
      modelAccess: { ...profile.modelAccess, deniedPrompts: ["secret"] },
    };
    const [tool, skill] = buildMcpOffer([chat(denied)], { desktop: true }).tools;
    const fn = skill!.definition.function;
    const description = fn.description ?? "";
    const listed = skill!.allowedKeys ?? [];
    expect([tool!.name, skill!.name, skill!.itemKind, listed.slice(0, 3)]).toEqual([
      "mcp_alpha_use_skill",
      "mcp_alpha_use_skill_2",
      "prompt",
      [hidden, "plan", "p0"],
    ]);
    expect(listed.length).toBeLessThan(32);
    expect(mcpServiceToolName([denied], denied, "prompt")).toBe(skill!.name);
    expect(description.endsWith(`\n+${32 - listed.length} more not offered`)).toBe(true);
    expect(listed.some((key) => key.startsWith("kk"))).toBe(false);
    expect(
      (fn.parameters as { properties: { name: { enum: string[] } } }).properties.name.enum,
    ).toEqual(skill!.allowedKeys);
    expect(skill!.allowedKeys).not.toContain("secret");
    expect(description.length).toBeLessThanOrEqual(MCP_TOOL_DESCRIPTION_CHARS);
    expect(description).toContain("tri\\u202Eage — ");
    expect(description).toContain("plan (arguments: goal*, tone)");
    expect(description).not.toContain("secret");
    expect(description).not.toContain("d".repeat(201));
  });

  it("offers no empty service tool", () => {
    const profile = mcpProfileWithTools("a", "Alpha", ["read"], {
      prompts: [{ name: "only", arguments: [] }],
    });
    const denied = { ...profile, modelAccess: { ...profile.modelAccess, deniedPrompts: ["only"] } };
    expect(names([chat(denied)])).toEqual(["mcp_alpha_read"]);
  });

  it("counts service tools in the offer limit", () => {
    const tools = Array.from({ length: 63 }, (_, index) => `t${index}`);
    const profile = mcpProfileWithTools("a", "A", tools, {
      prompts: [{ name: "skill", arguments: [] }],
      resources: [{ uri: "docs://a", name: "A" }],
    });
    const offer = buildMcpOffer([chat(profile)], { desktop: true });
    expect([offer.tools.length, offer.tools.at(-1)?.name, offer.omitted]).toEqual([
      64,
      "mcp_a_use_skill",
      1,
    ]);
  });

  it("never shares a prefix with a built-in tool name", () => {
    const builtIn = Object.values(toolNames).filter((value) => typeof value === "string");
    expect(builtIn.length).toBeGreaterThan(10);
    expect(builtIn.filter((name) => name.startsWith("mcp_"))).toEqual([]);
  });
});
