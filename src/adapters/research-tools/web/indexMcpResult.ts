import type { ChatWebPages } from "@application/ports";
import { webEvidenceId, type EvidenceRegistry } from "@application/sources";
import { MCP_SERVER_ID_CHARS, MCP_STORED_TEXT_CHARS } from "@core/mcp";
import type { McpSourceOrigin } from "@core/model";
import { mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";

/**
 * Saves the full text an MCP server returned to the chat's page index under its internal address,
 * so it is searched and read like a page and never replaces a real one; the names of its origin are
 * cut to what a stored page may hold. The text is sent to the embedding model only when `embed` is
 * set, and the result is undefined when the index keeps nothing.
 */
export async function indexMcpResult(
  deps: { webPages: ChatWebPages; evidence: EvidenceRegistry },
  input: { origin: McpSourceOrigin; embed: boolean; text: string; title: string },
  signal: AbortSignal,
): Promise<{ evidenceId: string; chars: number; embedded: boolean } | undefined> {
  const version = sha256Hex(input.text);
  const url = mcpSourceUrl(input.origin.serverId, version);
  const evidenceId = webEvidenceId(url);
  const record = await deps.webPages.save(
    {
      evidenceId,
      url,
      finalUrl: url,
      title: input.title,
      snippet: "",
      contentType: "text/plain",
      version,
      truncated: false,
      status: "read",
      mcp: {
        ...input.origin,
        serverId: input.origin.serverId.slice(0, MCP_SERVER_ID_CHARS),
        serverName: input.origin.serverName.slice(0, MCP_STORED_TEXT_CHARS),
        tool: input.origin.tool.slice(0, MCP_STORED_TEXT_CHARS),
        embed: input.embed,
      },
      text: input.text,
    },
    signal,
  );
  if (!record || signal.aborted) return undefined;
  if (input.embed) await deps.webPages.embed(evidenceId, signal, { url, finalUrl: url });
  const stored = input.embed ? await deps.webPages.get(evidenceId) : record;
  return { evidenceId, chars: record.chars, embedded: stored?.state === "indexed" };
}
