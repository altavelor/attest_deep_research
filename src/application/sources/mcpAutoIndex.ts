import {
  FIND_IN_PAGES_TOOL,
  INDEX_SEARCH_TOOL,
  READ_INDEX_CHUNK_TOOL,
  READ_PAGE_RANGE_TOOL,
} from "@core/agent";
import {
  MCP_AUTO_INDEX_HEAD_CHARS,
  MCP_AUTO_INDEX_MAX_PER_RUN,
  MCP_INDEX_SAVES_PER_RUN,
} from "@core/mcp";
import type { McpSourceOrigin } from "@core/model";
import { frameMcpText } from "@core/retrieval";
import type { McpResultHandles } from "./McpResultHandles";

export interface McpAutoIndex {
  readonly direct: boolean;
  save(
    input: { origin: McpSourceOrigin; embed: boolean; text: string; title: string },
    signal: AbortSignal,
  ): Promise<unknown>;
}

/** Tells whether the run may save the result under this key on its own: a text it saved before always, a new one while the run holds fewer than the allowed automatic and total saves. */
export function mayAutoIndex(handles: McpResultHandles, key: string): boolean {
  if (handles.saved.has(key)) return true;
  return (
    handles.autoSaved.size < MCP_AUTO_INDEX_MAX_PER_RUN &&
    handles.saved.size < MCP_INDEX_SAVES_PER_RUN
  );
}

/** Returns the first characters of a result text that the model gets in place of the whole of it. */
export function mcpAutoIndexHead(text: string): string {
  return text.slice(0, MCP_AUTO_INDEX_HEAD_CHARS);
}

/**
 * Builds what the model gets for a result saved to the chat's pages: the framed head and size
 * instead of the text and structured content, and a hint naming the tools that read the rest.
 */
export function mcpIndexedValue(
  value: Record<string, unknown>,
  saved: { evidenceId: string; resultId: string; text: string; direct: boolean },
): Record<string, unknown> {
  const { text: _text, structured: _structured, truncated: _truncated, ...rest } = value;
  const search = saved.direct ? FIND_IN_PAGES_TOOL : INDEX_SEARCH_TOOL;
  const read = saved.direct ? READ_PAGE_RANGE_TOOL : READ_INDEX_CHUNK_TOOL;
  return {
    ...rest,
    resultId: saved.resultId,
    evidenceId: saved.evidenceId,
    indexed: true,
    totalChars: saved.text.length,
    head: frameMcpText(mcpAutoIndexHead(saved.text)),
    hint: `The full result is stored ${saved.direct ? "for this answer" : "in this chat"}. Read more with ${search} and ${read}.`,
  };
}
