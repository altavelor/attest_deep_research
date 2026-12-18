import { revealMcpHiddenChars } from "@core/mcp";
import type { McpSourceOrigin, SourceReference } from "@core/model/source";
import { validatePublicWebUrl } from "@core/web";

/** Internal address of a text an MCP server supplied; it identifies the source and is never shown or opened. */
export function mcpSourceUrl(serverId: string, textSha256: string): string {
  return `mcp://${encodeURIComponent(serverId)}/${textSha256}`;
}

/** Returns the MCP origin of a web source, or undefined when it has none or a stored field has the wrong type. */
export function mcpSourceOrigin(source: SourceReference): McpSourceOrigin | undefined {
  if (source.kind !== "web") return undefined;
  const origin: unknown = source.mcp;
  if (typeof origin !== "object" || origin === null) return undefined;
  const { serverId, serverName, tool, claimedUrl } = origin as Record<string, unknown>;
  if (typeof serverId !== "string" || typeof serverName !== "string" || typeof tool !== "string") {
    return undefined;
  }
  if (claimedUrl !== undefined && typeof claimedUrl !== "string") return undefined;
  return { serverId, serverName, tool, ...(claimedUrl === undefined ? {} : { claimedUrl }) };
}

/**
 * Decides how an MCP source is shown: its claimed address when that is a public http(s) link without
 * credentials, otherwise "server › tool" with no link. Server and tool names are untrusted, so hidden
 * characters in them are revealed.
 */
export function mcpSourceDisplay(
  source: SourceReference,
): { label: string; href?: string; serverName: string } | undefined {
  const origin = mcpSourceOrigin(source);
  if (!origin) return undefined;
  const serverName = revealMcpHiddenChars(origin.serverName);
  const claimed =
    origin.claimedUrl === undefined ? undefined : validatePublicWebUrl(origin.claimedUrl);
  if (claimed?.ok) return { label: claimed.url, href: claimed.url, serverName };
  return { label: `${serverName} › ${revealMcpHiddenChars(origin.tool)}`, serverName };
}

/** Tells a model that an MCP server supplied a source's text and which address the server claimed for it. */
export function mcpProvenance(source: SourceReference): string | undefined {
  const display = mcpSourceDisplay(source);
  if (!display) return undefined;
  return `provided by MCP server ${display.serverName}${display.href ? `, claimed address ${display.href}` : ""}`;
}
