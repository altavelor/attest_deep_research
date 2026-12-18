import type { ChatWebPages } from "@application/ports";
import { webEvidenceId, type EvidenceRegistry } from "@application/sources";
import type { McpSourceOrigin } from "@core/model";
import { mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";

/**
 * Saves the full text an MCP server returned to the chat's page index under its internal address,
 * so it is searched and read like a page and never replaces a real one. The text is sent to the
 * embedding model only when `embed` is set; the result is undefined when the index keeps nothing.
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
      mcp: { ...input.origin, embed: input.embed },
      text: input.text,
    },
    signal,
  );
  if (!record || signal.aborted) return undefined;
  if (input.embed) await deps.webPages.embed(evidenceId, signal, { url, finalUrl: url });
  const stored = input.embed ? await deps.webPages.get(evidenceId) : record;
  return { evidenceId, chars: record.chars, embedded: stored?.state === "indexed" };
}
