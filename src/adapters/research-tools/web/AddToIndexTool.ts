import { toolFailure, INDEX_ADD_TOOL, INDEX_SEARCH_TOOL, READ_INDEX_CHUNK_TOOL } from "@core/agent";
import type { Tool } from "@core/agent";
import type { ChatWebPages } from "@application/ports";
import {
  mcpEvidenceId,
  validatePublicWebUrl,
  type DataSource,
  type DataSourceDescriptor,
  type EvidenceRegistry,
  type McpResultHandle,
  type McpResultHandles,
} from "@application/sources";
import { defineTool, str, text } from "@application/sources/tools";
import { MCP_CLAIMED_URL_CHARS, MCP_INDEX_SAVES_PER_RUN, revealMcpHiddenChars } from "@core/mcp";
import { indexMcpResult } from "./indexMcpResult";
import { webPageCancelledFailure } from "./loadRegisteredWebPage";

const MAX_TITLE_CHARS = 300;
const MAX_RESULT_ID_CHARS = 100;
const MAX_URL_INPUT_CHARS = 10_000;

export interface AddToIndexDeps {
  webPages: ChatWebPages;
  evidence: EvidenceRegistry;
  handles: McpResultHandles;
}

/** Returns the address the model names for a result when it is a public link that the call or its text shows, else undefined. */
function claimedAddress(handle: McpResultHandle, named: string | undefined): string | undefined {
  const given = named?.trim();
  if (!given) return undefined;
  const valid = validatePublicWebUrl(given);
  const shown =
    JSON.stringify(handle.args).includes(JSON.stringify(given).slice(1, -1)) ||
    handle.text.includes(given);
  return valid.ok && valid.url.length <= MCP_CLAIMED_URL_CHARS && shown ? valid.url : undefined;
}

export const AddToIndexTool = defineTool<
  AddToIndexDeps,
  { resultId: string; url?: string; title?: string },
  unknown
>({
  name: INDEX_ADD_TOOL,
  description:
    "Save the full text of an MCP tool result, taken by the resultId that call returned, to this chat's index, where search_index finds it and read_index_chunk reads it, also in later messages. Use it when a result was cut or is worth keeping. Optionally give the public address the text came from as url, but only an address that appears in the call's arguments or in the text, and a title.",
  schema: {
    resultId: str(MAX_RESULT_ID_CHARS, {
      required: true,
      description: "The resultId of an MCP tool result of this run.",
    }),
    url: text({
      maxLength: MAX_URL_INPUT_CHARS,
      description: "Public address the text came from, shown as its source.",
    }),
    title: str(MAX_TITLE_CHARS, { description: "Short title for the saved text." }),
  },
  execute: async (deps, input, context) => {
    const handle = deps.handles.get(input.resultId);
    if (!handle) {
      return toolFailure(
        "unknown-mcp-result",
        "This result handle is not available in this run. Use a resultId returned by an MCP tool call in this run.",
      );
    }
    const key = mcpEvidenceId(handle.origin.serverId, handle.text);
    if (!deps.handles.saved.has(key) && deps.handles.saved.size >= MCP_INDEX_SAVES_PER_RUN) {
      return toolFailure(
        "mcp-index-limit",
        "This run has already saved the most MCP results to the chat index it may. Search what is saved with search_index.",
      );
    }
    const claimedUrl = claimedAddress(handle, input.url);
    const stored = await indexMcpResult(
      deps,
      {
        origin: { ...handle.origin, ...(claimedUrl ? { claimedUrl } : {}) },
        embed: handle.embed,
        text: handle.text,
        title: input.title === undefined ? handle.title : revealMcpHiddenChars(input.title),
      },
      context.signal,
    );
    if (!stored) {
      return context.signal.aborted
        ? webPageCancelledFailure()
        : toolFailure("mcp-result-not-stored", "The chat index could not keep this result.");
    }
    deps.handles.saved.add(key);
    return {
      ok: true,
      value: {
        evidenceId: stored.evidenceId,
        chars: stored.chars,
        search: INDEX_SEARCH_TOOL,
        read: READ_INDEX_CHUNK_TOOL,
        ...(input.url === undefined ? {} : { urlAccepted: claimedUrl !== undefined }),
      },
    };
  },
});

/** Offers `add_to_index` for the MCP results of a run whose chat keeps pages in an index. */
export class McpIndexSource implements DataSource {
  readonly descriptor: DataSourceDescriptor = {
    id: "mcp-index",
    kind: "mcp",
    title: "MCP results in the chat index",
    available: true,
  };

  constructor(private readonly deps: AddToIndexDeps) {}

  tools(): Tool[] {
    return [new AddToIndexTool(this.deps)];
  }
}
