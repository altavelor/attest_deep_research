import type { ChatMcpServer } from "./chatServers";
import type { McpOffer } from "./offer";
import { mcpRoleIsSource, type McpServerRole } from "./role";

export interface McpTurnSource {
  serverId: string;
  serverName: string;
  role: McpServerRole;
  usage: string;
  embedResults: boolean;
  tools: readonly string[];
  callTools?: readonly string[];
}

/**
 * Describes each server that has at least one tool in the offer, in offer order, with the names of its offered tools.
 * A server offered only through its skill or resource tools cannot search or query, so it gets the `actions` role.
 */
export function mcpTurnSources(
  offer: McpOffer,
  servers: readonly ChatMcpServer[],
): McpTurnSource[] {
  return servers.flatMap(({ profile }) => {
    const offered = offer.tools.filter((tool) => tool.serverId === profile.id);
    const tools = offered.map((tool) => tool.name);
    return tools.length === 0
      ? []
      : [
          {
            serverId: profile.id,
            serverName: profile.name,
            role: offered.some((tool) => tool.itemKind === "tool") ? profile.role : "actions",
            usage: profile.usage,
            embedResults: profile.embedResults,
            tools,
            callTools: offered.filter((tool) => tool.itemKind === "tool").map((tool) => tool.name),
          },
        ];
  });
}

/**
 * Tells whether a turn has an MCP server that counts as a source, and whether any such server lets
 * its results go to the embedding model.
 */
export function mcpPageSources(sources: readonly McpTurnSource[]): { embed: boolean } | undefined {
  const own = sources.filter((source) => mcpRoleIsSource(source.role));
  return own.length === 0 ? undefined : { embed: own.some((source) => source.embedResults) };
}
