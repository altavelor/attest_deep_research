import {
  MCP_PROTOCOL_VERSION,
  readMcpServerProfiles,
  type McpPromptSummary,
  type McpResourceSummary,
  type McpServerProfile,
  type McpToolSummary,
} from "@core/mcp";

/** Builds a valid HTTP MCP server profile with the given id and default state. */
export function mcpServerProfile(id: string, enabledByDefault: boolean): McpServerProfile {
  const [profile] = readMcpServerProfiles([
    {
      id,
      name: `Server ${id}`,
      enabledByDefault,
      transport: { kind: "streamable-http", url: `https://${id}.example/mcp`, headers: [] },
    },
  ]);
  if (!profile) throw new Error(`Profile ${id} is not valid.`);
  return profile;
}

/** Builds a checked HTTP profile whose stored catalog lists tools with the given names, and optionally skills and resources. */
export function mcpProfileWithTools(
  id: string,
  name: string,
  tools: readonly (string | Partial<McpToolSummary>)[],
  extra: { prompts?: McpPromptSummary[]; resources?: McpResourceSummary[] } = {},
): McpServerProfile {
  return {
    ...mcpServerProfile(id, true),
    name,
    catalog: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: id },
      supports: { tools: true, prompts: false, resources: false },
      tools: tools.map((tool) => ({
        inputSchema: { type: "object" },
        readOnlyHint: false,
        destructiveHint: false,
        ...(typeof tool === "string" ? { name: tool } : { name: "tool", ...tool }),
      })),
      prompts: extra.prompts ?? [],
      resources: extra.resources ?? [],
      truncated: false,
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

/** Builds a valid stdio MCP server profile; the secret `TOKEN` variable is set to `s3cret-token`. */
export function mcpStdioProfile(
  id: string,
  transport: { command?: string; args?: string[]; cwd?: string } = {},
): McpServerProfile {
  const [profile] = readMcpServerProfiles([
    {
      id,
      name: `Server ${id}`,
      enabledByDefault: true,
      transport: {
        kind: "stdio",
        command: transport.command ?? "/usr/local/bin/fs-server",
        args: transport.args ?? ["--root", "~/Vault $HOME", "a b"],
        env: [
          { name: "TOKEN", value: "s3cret-token", secret: true },
          { name: "PATH", value: "/profile/bin", secret: false },
        ],
        ...(transport.cwd ? { cwd: transport.cwd } : {}),
      },
    },
  ]);
  if (!profile) throw new Error(`Profile ${id} is not valid.`);
  return profile;
}
