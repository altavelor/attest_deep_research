import { revealMcpHiddenChars } from "@core/mcp";
import type { McpSourceOrigin, SourceReference } from "@core/model/source";
import { validatePublicWebUrl } from "@core/web";

/** Internal address of a text an MCP server supplied; it identifies the source and is never shown or opened. */
export function mcpSourceUrl(serverId: string, textSha256: string): string {
  return `mcp://${encodeURIComponent(serverId)}/${textSha256}`;
}

/** Tells whether an address is the internal address of a text an MCP server supplied. */
export function isMcpSourceUrl(url: string): boolean {
  return url.startsWith("mcp://");
}

const MCP_TEXT_OPEN = "<mcp-source-text>";
const MCP_TEXT_CLOSE = "</mcp-source-text>";
const MCP_TEXT_WITHHELD = "[MCP source text withheld]";

/** Frames the prompt text of an MCP source so that logs and reports can find and withhold it; a copy of the frame inside the text is broken. */
export function frameMcpText(block: string): string {
  const safe = block.replace(/<(\/?)\s*mcp-source-text\s*>/giu, "<$1 mcp-source-text>");
  return `${MCP_TEXT_OPEN}\n${safe}\n${MCP_TEXT_CLOSE}`;
}

/** Frames text that comes from an MCP source and leaves any other text as it is. */
export function frameMcpTextIf(fromMcp: boolean, text: string): string {
  return fromMcp ? frameMcpText(text) : text;
}

/** Replaces every framed MCP source text, up to its closing frame or the end of the string, with a placeholder. */
export function withholdMcpText(value: string): string {
  return value.replace(/<mcp-source-text>[\s\S]*?(?:<\/mcp-source-text>|$)/gu, MCP_TEXT_WITHHELD);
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

/** Tells whether a source carries MCP-supplied text, by its origin or, for a damaged stored chat, by its internal address alone. */
export function isMcpSource(source: SourceReference): boolean {
  return (
    mcpSourceOrigin(source) !== undefined || (source.kind === "web" && isMcpSourceUrl(source.url))
  );
}

/** Names an MCP source as "server › tool" without any address the server claimed, or "MCP server" when its origin is unreadable; undefined for other sources. */
export function mcpSourceCaption(source: SourceReference): string | undefined {
  if (!isMcpSource(source)) return undefined;
  const origin = mcpSourceOrigin(source);
  return origin
    ? `${revealMcpHiddenChars(origin.serverName)} › ${revealMcpHiddenChars(origin.tool)}`
    : "MCP server";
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
  if (!display) return isMcpSource(source) ? "provided by an MCP server" : undefined;
  return `provided by MCP server ${display.serverName}${display.href ? `, claimed address ${display.href}` : ""}`;
}

/** Percent-encodes what could end a Markdown link destination early, so an address a server claimed cannot start a second link. */
export function mcpLinkDestination(href: string): string {
  return href
    .replace(/%(?![0-9a-f]{2})/giu, "%25")
    .replace(/[()<>\s|`\\]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
