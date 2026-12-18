import type { McpApprovalPort, McpClientPort, McpTurnToolset } from "@application/ports";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import type { McpServerRole } from "@core/mcp";
import { mcpProfileWithTools } from "./mcpProfiles";

const allowAll: McpApprovalPort = { request: async () => "allow" };

/** Builds the MCP toolset of a turn with one approved server of the given role whose only tool, `read_page`, always returns the given text. */
export function mcpSourceToolset(text: string, role: McpServerRole = "web-search"): McpTurnToolset {
  const client = {
    callTool: async () => ({ content: [{ type: "text", text }] }),
  } as unknown as McpClientPort;
  return createMcpTurnToolset({
    servers: [
      {
        profile: {
          ...mcpProfileWithTools("docs", "Docs", ["read_page"]),
          role,
          toolApproval: "allow-all",
        },
        enabled: true,
        overridden: false,
      },
    ],
    desktop: true,
    chatSessionId: "chat-1",
    client,
    approval: allowAll,
  });
}
