import {
  toolFailure,
  FIND_IN_PAGES_TOOL,
  INDEX_ADD_TOOL,
  INDEX_SEARCH_TOOL,
  READ_INDEX_CHUNK_TOOL,
  READ_PAGE_RANGE_TOOL,
} from "@core/agent";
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
import { decorateTool } from "../index/decorateTool";
import { indexMcpResult } from "./indexMcpResult";
import { FindInPagesTool, ReadPageRangeTool } from "./PageSearchTools";
import { webPageCancelledFailure } from "./loadRegisteredWebPage";

const MAX_TITLE_CHARS = 300;
const MAX_MODEL_TITLE_CHARS = 100;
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
        title:
          input.title === undefined
            ? handle.title
            : revealMcpHiddenChars(input.title).slice(0, MAX_MODEL_TITLE_CHARS),
      },
      context.signal,
    );
    if (!stored) {
      return context.signal.aborted
        ? webPageCancelledFailure()
        : toolFailure("mcp-result-not-stored", "The chat index could not keep this result.");
    }
    deps.handles.saved.set(key, stored.chars);
    return {
      ok: true,
      value: {
        evidenceId: stored.evidenceId,
        chars: stored.chars,
        search: deps.webPages.direct ? FIND_IN_PAGES_TOOL : INDEX_SEARCH_TOOL,
        read: deps.webPages.direct ? READ_PAGE_RANGE_TOOL : READ_INDEX_CHUNK_TOOL,
        ...(input.url === undefined ? {} : { urlAccepted: claimedUrl !== undefined }),
      },
    };
  },
});

const RUN_ONLY_DESCRIPTION =
  "Keep the full text of an MCP tool result, taken by the resultId that call returned, for the rest of this answer, where find_in_pages searches it and read_page_range reads it with the resultId find_in_pages gives. The text is not kept for later messages. Use it when a result was cut or is worth searching. Optionally give the public address the text came from as url, but only an address that appears in the call's arguments or in the text, and a title.";

/**
 * Offers `add_to_index` for the MCP results of a run. A chat that keeps pages in an index saves
 * them there; one that keeps the pages of a run in memory, with no web source to offer them, also
 * gets the tools that search and read them and is told the text lasts until the answer ends.
 */
export class McpIndexSource implements DataSource {
  readonly descriptor: DataSourceDescriptor = {
    id: "mcp-index",
    kind: "mcp",
    title: "MCP results in the chat index",
    available: true,
  };

  constructor(
    private readonly deps: AddToIndexDeps,
    private readonly contributesPageReaders = true,
  ) {}

  tools(): Tool[] {
    const add = new AddToIndexTool(this.deps);
    if (!this.deps.webPages.direct) return [add];
    const { evidence, webPages } = this.deps;
    const { definition } = add;
    const runOnly = decorateTool(add, {
      definition: {
        ...definition,
        function: { ...definition.function, description: RUN_ONLY_DESCRIPTION },
      },
    });
    if (!this.contributesPageReaders) return [runOnly];
    return [
      runOnly,
      new FindInPagesTool({ evidence, webPages, pagesFrom: "mcp" }),
      new ReadPageRangeTool({ evidence, webPages, pagesFrom: "mcp" }),
    ];
  }
}
