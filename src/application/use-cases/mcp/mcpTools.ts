import { toolFailure, type Tool, type ToolContext, type ToolExecution } from "@core/agent";
import {
  buildMcpOffer,
  McpCallLog,
  mcpDiagnosticText,
  mcpServerDiagnostics,
  mcpTurnSources,
  isMcpItemAllowed,
  MCP_ERROR_DETAIL_CHARS,
  MCP_RESULT_CHARS,
  MCP_STORED_RESULT_CHARS,
  mcpResultText,
  McpError,
  mcpRoleIsSource,
  mcpArgumentsWithinLimit,
  mcpSecretValues,
  mcpServerOffered,
  revealMcpHiddenChars,
  shapeMcpToolResult,
  validateMcpArguments,
  type McpOfferedTool,
  type McpServerProfile,
} from "@core/mcp";
import type { McpTurnToolset } from "@application/ports";
import {
  approveMcpCall,
  invokeMcp,
  mcpFailure,
  type McpCallRunner,
  type McpCallTrace,
  type McpServerLookup,
  type McpTurnToolsetInput,
} from "./mcpCallSupport";
import { mcpServiceLabel, mcpServiceTool } from "./mcpServiceTools";

export type { McpTurnToolsetInput } from "./mcpCallSupport";

const MCP_PENDING_FULL_RESULTS = 8;

type FullResultStore = (
  callId: string,
  result: { text: string; args: Record<string, unknown> },
  serverId: string,
) => void;

/**
 * Builds the MCP tools of one turn from the chat's servers. Each call re-reads
 * the server's current profile, so an item denied or a server turned off during
 * the turn is refused without contacting it, and every finished call is logged for diagnostics.
 */
export function createMcpTurnToolset(input: McpTurnToolsetInput): McpTurnToolset {
  const offer = buildMcpOffer(input.servers, {
    desktop: input.desktop,
    ...(input.launchAllowed ? { launchAllowed: input.launchAllowed } : {}),
  });
  const byName = new Map(offer.tools.map((tool) => [tool.name, tool]));
  const sources = mcpTurnSources(offer, input.servers);
  const initial = new Map(input.servers.map((server) => [server.profile.id, server]));
  const lookup: McpServerLookup = input.current ?? ((serverId) => initial.get(serverId));
  const log = new McpCallLog();
  const fullResults = new Map<string, { text: string; args: Record<string, unknown> }>();
  const sourceServers = new Set(
    sources.filter((source) => mcpRoleIsSource(source.role)).map((source) => source.serverId),
  );
  const keepFullResult: FullResultStore = (callId, result, serverId) => {
    if (!sourceServers.has(serverId)) return;
    fullResults.set(callId, result);
    for (const key of fullResults.keys()) {
      if (fullResults.size <= MCP_PENDING_FULL_RESULTS) break;
      fullResults.delete(key);
    }
  };
  const now = input.now ?? Date.now;
  const secretsOf = (serverId: string): string[] =>
    [initial.get(serverId), lookup(serverId)].flatMap((server) =>
      server ? mcpSecretValues(server.profile) : [],
    );
  const logged = (offered: McpOfferedTool, run: McpCallRunner): Tool => ({
    definition: offered.definition,
    parseInput: (args) => ({ ok: true, value: args }),
    execute: async (args, context) => {
      const trace: McpCallTrace = { item: offered.itemName, approval: "none" };
      fullResults.delete(context.callId);
      const started = now();
      const result = await run(args as Record<string, unknown>, context, trace);
      const secrets = secretsOf(offered.serverId);
      log.record({
        server: mcpDiagnosticText(offered.serverName, secrets),
        item: mcpDiagnosticText(trace.item, secrets),
        itemKind: offered.itemKind,
        durationMs: Math.max(0, now() - started),
        ok: result.ok,
        ...(result.ok ? {} : { errorCode: mcpDiagnosticText(result.error.code, secrets) }),
        approval: trace.approval,
      });
      return result;
    },
  });
  return {
    tools: offer.tools.map((offered) =>
      logged(
        offered,
        offered.itemKind === "tool"
          ? mcpTool(offered, input, lookup, keepFullResult)
          : mcpServiceTool(offered, input, lookup),
      ),
    ),
    sources: () => sources,
    fullResult: (callId) => {
      const result = fullResults.get(callId);
      fullResults.delete(callId);
      return result;
    },
    diagnostics: () => ({
      servers: input.servers.map((server) =>
        mcpServerDiagnostics(
          server,
          offer.tools.filter((tool) => tool.serverId === server.profile.id).length,
        ),
      ),
      calls: log.snapshot(),
      omittedTools: offer.omitted,
    }),
    labelOf: (name, args) => {
      const tool = byName.get(name);
      if (!tool) return undefined;
      if (tool.itemKind !== "tool") return mcpServiceLabel(tool, lookup, args);
      return `${revealMcpHiddenChars(tool.serverName)} › ${revealMcpHiddenChars(tool.itemName)}`;
    },
  };
}

function mcpTool(
  offered: McpOfferedTool,
  input: McpTurnToolsetInput,
  lookup: McpServerLookup,
  remember: FullResultStore,
): McpCallRunner {
  return async (args, context, trace) => {
    const server = lookup(offered.serverId);
    const profile = server?.profile;
    const summary =
      server &&
      profile &&
      mcpServerOffered(server, input.desktop, input.launchAllowed) &&
      isMcpItemAllowed(profile.modelAccess, "tool", offered.itemName)
        ? profile.catalog?.tools.find((tool) => tool.name === offered.itemName)
        : undefined;
    if (!profile || !summary) {
      return mcpFailure(
        new McpError("mcp-item-not-permitted", `${offered.itemName} is not offered.`),
      );
    }
    if (!mcpArgumentsWithinLimit(args)) {
      return toolFailure("invalid-input", "The arguments are too large for an MCP call.");
    }
    const problem = validateMcpArguments(summary.inputSchema, args);
    if (problem) return toolFailure("invalid-input", problem);
    const declined = await approveMcpCall(
      input,
      profile,
      {
        itemKind: "tool",
        itemName: offered.itemName,
        ...(summary.title === undefined ? {} : { itemTitle: summary.title }),
        arguments: args,
        readOnly: summary.readOnlyHint,
        destructive: summary.destructiveHint,
      },
      context,
      trace,
    );
    if (declined) return declined;
    return call(offered, profile, args, input, context, remember);
  };
}

async function call(
  offered: McpOfferedTool,
  profile: McpServerProfile,
  args: Record<string, unknown>,
  input: McpTurnToolsetInput,
  context: ToolContext,
  remember: FullResultStore,
): Promise<ToolExecution<Record<string, unknown>>> {
  const secrets = mcpSecretValues(profile);
  const invoked = await invokeMcp(
    () => input.client.callTool(profile, offered.itemName, args, context.signal),
    secrets,
    context,
  );
  if (!invoked.ok) return invoked;
  const shaped = shapeMcpToolResult(invoked.result, MCP_RESULT_CHARS, secrets);
  if (shaped.isError) {
    return mcpFailure(new McpError("mcp-tool-error", shaped.text.slice(0, MCP_ERROR_DETAIL_CHARS)));
  }
  const stored = shaped.truncated
    ? shapeMcpToolResult(invoked.result, MCP_STORED_RESULT_CHARS, secrets)
    : shaped;
  const fullText = mcpResultText(stored);
  if (fullText.trim() !== "") remember(context.callId, { text: fullText, args }, offered.serverId);
  const { isError: _isError, ...value } = shaped;
  return {
    ok: true,
    value: {
      source: "mcp",
      server: profile.name,
      tool: offered.itemName,
      untrusted: true,
      ...value,
    },
  };
}
