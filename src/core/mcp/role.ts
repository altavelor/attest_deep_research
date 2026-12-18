export type McpServerRole = "web-search" | "database" | "actions";

export const MCP_SERVER_ROLES: readonly McpServerRole[] = ["web-search", "database", "actions"];

/** Reads a stored server role; a missing or unknown value is the role that makes no source. */
export function readMcpServerRole(value: unknown): McpServerRole {
  return MCP_SERVER_ROLES.find((role) => role === value) ?? "actions";
}

/** Tells whether the text a server of this role returns is sent to the embedding model unless its profile says otherwise. */
export function mcpEmbedsByDefault(role: McpServerRole): boolean {
  return role === "web-search";
}

/** Tells whether what a server of this role returns counts as a source for answers. */
export function mcpRoleIsSource(role: McpServerRole): boolean {
  return role !== "actions";
}
