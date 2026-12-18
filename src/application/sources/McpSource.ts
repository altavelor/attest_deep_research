import type { Tool, ToolContext, ToolExecution } from "@core/agent";
import {
  MCP_CLAIMED_URL_CHARS,
  MCP_EVIDENCE_ITEMS,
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
import { validatePublicWebUrl } from "./WebUrlPolicy";

/**
 * Contributes the MCP tools offered for one turn to the research tool registry. With an evidence
 * registry, a successful result of a source-role server is registered and the model gets its
 * `evidenceId`, up to the evidence limit of the run.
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
          this.withEvidenceId(evidence, await tool.execute(input, context), server, context),
      };
    });
  }

  private withEvidenceId(
    evidence: EvidenceRegistry,
    execution: ToolExecution<unknown>,
    server: McpTurnSource,
    context: ToolContext,
  ): ToolExecution<unknown> {
    const full = this.toolset.fullResult(context.callId);
    if (!execution.ok || !full) return execution;
    const value = execution.value as Pick<McpShapedResult, "text" | "structured"> &
      Record<string, unknown>;
    const id = mcpEvidenceId(server.serverId, full.text);
    if (!this.registered.has(id) && this.registered.size >= MCP_EVIDENCE_ITEMS) return execution;
    this.registered.add(id);
    const tool = String(value.tool);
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
    const evidenceId = evidence.registerMcpResult(
      {
        origin,
        title: `${revealMcpHiddenChars(server.serverName)} › ${revealMcpHiddenChars(tool)}`,
        text: mcpResultText(value),
        fullText: full.text,
      },
      { callId: context.callId },
    );
    return { ...execution, value: { ...value, evidenceId } };
  }
}
