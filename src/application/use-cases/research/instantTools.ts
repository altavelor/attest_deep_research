import {
  FIND_IN_PAGES_TOOL,
  INDEX_ADD_TOOL,
  READ_PAGE_RANGE_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
  toolFailure,
  type ChatToolCall,
  type ChatToolDefinition,
} from "@core/agent";
import type { McpTurnToolset } from "@application/ports/mcp";
import type {
  EvidenceSnapshotProvider,
  NoteToolExecution,
  NoteToolService,
} from "@application/research/toolPorts";
import type { ToolManager } from "@application/tools/ToolManager";
import { serializeExecution } from "./thinkingToolExecution";

export interface InstantMcpTools {
  toolset: McpTurnToolset;
  tools: ToolManager;
  evidence: EvidenceSnapshotProvider;
  pageTools?: readonly string[];
}

const PAGE_TOOLS: ReadonlySet<string> = new Set([
  INDEX_ADD_TOOL,
  FIND_IN_PAGES_TOOL,
  READ_PAGE_RANGE_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
]);

/** Names the tools of a registry that save and read the pages of the chat or of the run: `add_to_index` and the page tools. */
export function pageToolNames(tools: ToolManager): string[] {
  return tools
    .definitions()
    .map((definition) => definition.function.name)
    .filter((name) => PAGE_TOOLS.has(name) || tools.pageScope(name) !== undefined);
}

export interface InstantTools {
  definitions: ChatToolDefinition[];
  execute(call: ChatToolCall, signal: AbortSignal | undefined): Promise<NoteToolExecution>;
}

/**
 * Joins the vault note tools and the MCP tools of a turn into the definitions and the executor of
 * one tool loop. Only tools the MCP toolset declares, and the page tools its turn names, are
 * offered or run, so any other tool of its manager stays out of reach of the model.
 */
export function instantTools(
  noteTools: NoteToolService | undefined,
  mcp: InstantMcpTools | undefined,
): InstantTools {
  const mcpNames = [
    ...(mcp?.toolset.tools ?? []).map((tool) => tool.definition.function.name),
    ...(mcp?.pageTools ?? []),
  ];
  return {
    definitions: [...(noteTools?.definitions() ?? []), ...(mcp?.tools.definitions(mcpNames) ?? [])],
    async execute(call, signal) {
      if (mcp && mcpNames.includes(call.name)) {
        return serializeExecution(await mcp.tools.execute(call, { signal }));
      }
      if (noteTools) return noteTools.execute(call);
      return serializeExecution(
        toolFailure("tool-not-offered", `Tool ${call.name} is not offered in this turn.`),
      );
    },
  };
}
