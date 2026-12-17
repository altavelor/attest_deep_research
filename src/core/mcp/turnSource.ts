import type { ChatMcpServer } from "./chatServers";
import type { McpOffer } from "./offer";
import type { McpServerRole } from "./role";

export interface McpTurnSource {
  serverId: string;
  serverName: string;
  role: McpServerRole;
  usage: string;
  tools: readonly string[];
}

/** Describes each server that has at least one tool in the offer, in offer order, with the names of its offered tools. */
export function mcpTurnSources(
  offer: McpOffer,
  servers: readonly ChatMcpServer[],
): McpTurnSource[] {
  return servers.flatMap(({ profile }) => {
    const tools = offer.tools
      .filter((tool) => tool.serverId === profile.id)
      .map((tool) => tool.name);
    return tools.length === 0
      ? []
      : [
          {
            serverId: profile.id,
            serverName: profile.name,
            role: profile.role,
            usage: profile.usage,
            tools,
          },
        ];
  });
}
