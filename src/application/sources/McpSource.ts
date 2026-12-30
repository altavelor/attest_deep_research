import type { Tool, ToolContext, ToolExecution } from "@core/agent";
import {
  MCP_CLAIMED_URL_CHARS,
  MCP_EVIDENCE_ITEMS,
  MCP_RESULT_CHARS,
  mcpResultText,
  mcpRoleIsSource,
  revealMcpHiddenChars,
  type McpShapedResult,
  type McpTurnSource,
} from "@core/mcp";
import type { McpSourceOrigin } from "@core/model";
import type { McpTurnToolset } from "@application/ports";
import type { DataSource, DataSourceDescriptor } from "./DataSource";
import { mcpEvidenceId, type EvidenceRegistry } from "./evidence";
import type { McpResultHandles } from "./McpResultHandles";
import { mayAutoIndex, mcpAutoIndexHead, mcpIndexedValue, type McpAutoIndex } from "./mcpAutoIndex";
import { validatePublicWebUrl } from "./WebUrlPolicy";

const TITLE_PART_CHARS = 64;

/** Reveals the hidden characters of a server or tool name and cuts it to the length a source title may carry. */
function titlePart(name: string): string {
  return revealMcpHiddenChars(name).slice(0, TITLE_PART_CHARS);
}

/**
 * Contributes the MCP tools offered for one turn to the research tool registry. With an evidence
 * registry, a successful result of a source-role server is registered and the model gets its
 * `evidenceId`, up to the evidence limit of the run, and with a handle store also a `resultId` that
 * `add_to_index` takes the full text by. With an auto index, a result longer than the model would
 * be shown is saved there before it is returned, and the model gets its head and how to read on.
 */
export class McpSource implements DataSource {
  readonly descriptor: DataSourceDescriptor = {
    id: "mcp",
    kind: "mcp",
    title: "MCP servers",
    available: true,
  };
  private readonly registered = new Set<string>();

  constructor(
    private readonly toolset: McpTurnToolset,
    private readonly evidence?: EvidenceRegistry,
    private readonly handles?: McpResultHandles,
    private readonly autoIndex?: McpAutoIndex,
  ) {}

  tools(): Tool[] {
    const { evidence } = this;
    if (!evidence) return this.toolset.tools;
    const servers = new Map(
      this.toolset
        .sources()
        .filter((source) => mcpRoleIsSource(source.role))
        .flatMap((source) => source.tools.map((name) => [name, source] as const)),
    );
    return this.toolset.tools.map((tool) => {
      const server = servers.get(tool.definition.function.name);
      if (!server) return tool;
      return {
        ...tool,
        execute: async (input, context) =>
          await this.withEvidenceId(evidence, await tool.execute(input, context), server, context),
      };
    });
  }

  private async withEvidenceId(
    evidence: EvidenceRegistry,
    execution: ToolExecution<unknown>,
    server: McpTurnSource,
    context: ToolContext,
  ): Promise<ToolExecution<unknown>> {
    const full = this.toolset.fullResult(context.callId);
    if (!execution.ok || !full) return execution;
    const value = execution.value as Pick<McpShapedResult, "text" | "structured"> &
      Record<string, unknown>;
    const tool = String(value.tool);
    if (tool === "browser_find" || tool === "browser_navigate") return execution;
    const id = mcpEvidenceId(server.serverId, full.text);
    if (!this.registered.has(id) && this.registered.size >= MCP_EVIDENCE_ITEMS) return execution;
    this.registered.add(id);
    const claimed =
      typeof full.args.url === "string" ? validatePublicWebUrl(full.args.url) : undefined;
    const origin: McpSourceOrigin = {
      serverId: server.serverId,
      serverName: server.serverName,
      tool,
      ...(claimed?.ok && claimed.url.length <= MCP_CLAIMED_URL_CHARS
        ? { claimedUrl: claimed.url }
        : {}),
    };
    const title = `${titlePart(server.serverName)} › ${titlePart(tool)}`;
    const indexed =
      value.truncated === true
        ? await this.saveLongResult(
            { origin, embed: server.embedResults, title, text: full.text },
            context,
          )
        : undefined;
    const evidenceId = evidence.registerMcpResult(
      {
        origin,
        title,
        text: indexed !== undefined ? mcpAutoIndexHead(full.text) : mcpResultText(value),
        fullText: full.text,
      },
      { callId: context.callId },
    );
    const resultId = this.handles?.add({
      origin,
      embed: server.embedResults,
      title,
      text: full.text,
      args: full.args,
    });
    if (indexed !== undefined && this.autoIndex && resultId) {
      return {
        ...execution,
        value: mcpIndexedValue(value, {
          evidenceId,
          resultId,
          text: full.text,
          chars: indexed,
          direct: this.autoIndex.direct,
        }),
      };
    }
    return { ...execution, value: { ...value, evidenceId, ...(resultId ? { resultId } : {}) } };
  }

  private async saveLongResult(
    input: { origin: McpSourceOrigin; embed: boolean; title: string; text: string },
    context: ToolContext,
  ): Promise<number | undefined> {
    const { handles, autoIndex } = this;
    if (!handles || !autoIndex || input.text.length <= MCP_RESULT_CHARS) return undefined;
    const key = mcpEvidenceId(input.origin.serverId, input.text);
    const kept = handles.saved.get(key);
    if (kept !== undefined) return kept;
    if (!mayAutoIndex(handles)) return undefined;
    let stored: { chars: number } | undefined;
    try {
      stored = await autoIndex.save(input, context.signal);
    } catch {
      stored = undefined;
    }
    if (context.signal.aborted) {
      throw context.signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (!stored) return undefined;
    handles.autoSaved.add(key);
    handles.saved.set(key, stored.chars);
    return stored.chars;
  }
}
