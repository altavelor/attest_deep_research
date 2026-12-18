import { toolFailure, type ChatToolCall, type ChatToolDefinition } from "@core/agent";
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
}

export interface InstantTools {
  definitions: ChatToolDefinition[];
  execute(call: ChatToolCall, signal: AbortSignal | undefined): Promise<NoteToolExecution>;
}

/**
 * Joins the vault note tools and the MCP tools of a turn into the definitions and the executor of
 * one tool loop. Only tools the MCP toolset declares are offered or run, so any other tool of its
 * manager stays out of reach of the model.
 */
export function instantTools(
  noteTools: NoteToolService | undefined,
  mcp: InstantMcpTools | undefined,
): InstantTools {
  const mcpNames = (mcp?.toolset.tools ?? []).map((tool) => tool.definition.function.name);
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
