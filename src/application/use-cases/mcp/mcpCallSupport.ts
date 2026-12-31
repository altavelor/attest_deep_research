import { toolFailure, type ToolContext, type ToolExecution } from "@core/agent";
import {
  isMcpError,
  McpError,
  mcpNeedsApproval,
  redactMcpError,
  type ChatMcpServer,
  type McpErrorCode,
  type McpLaunchCheck,
  type McpServerProfile,
} from "@core/mcp";
import type { McpApprovalPort, McpApprovalRequest, McpClientPort } from "@application/ports";

export interface McpTurnToolsetInput {
  servers: readonly ChatMcpServer[];
  desktop: boolean;
  chatSessionId: string;
  client: McpClientPort;
  approval: McpApprovalPort;
  current?: (serverId: string) => ChatMcpServer | undefined;
  now?: () => number;
  launchAllowed?: McpLaunchCheck;
}

export interface McpCallTrace {
  item: string;
  approval: "none" | "asked";
}

export type McpCallRunner = (
  args: Record<string, unknown>,
  context: ToolContext,
  trace: McpCallTrace,
) => Promise<ToolExecution<Record<string, unknown>>>;

export type McpServerLookup = (serverId: string) => ChatMcpServer | undefined;

export type McpCallApproval = Omit<
  McpApprovalRequest,
  "chatSessionId" | "callId" | "serverId" | "serverName"
>;

export type McpCallFailure = Extract<ToolExecution<never>, { ok: false }>;

const RETRYABLE: ReadonlySet<McpErrorCode> = new Set(["mcp-timeout", "mcp-unreachable"]);

/** Turns an MCP error into a tool failure that is retryable only for timeouts and unreachable servers. */
export function mcpFailure(error: McpError): McpCallFailure {
  return toolFailure(error.code, error.message, RETRYABLE.has(error.code)) as McpCallFailure;
}

/** Rethrows the abort reason of a cancelled turn so that a late answer is ignored. */
export function throwIfAborted(context: ToolContext): void {
  if (!context.signal.aborted) return;
  throw context.signal.reason ?? new DOMException("Aborted", "AbortError");
}

/**
 * Asks the user for a call when the profile's approval mode requires it and marks the trace as
 * asked. Returns a failure when the call was declined and undefined when it may proceed.
 */
export async function approveMcpCall(
  input: McpTurnToolsetInput,
  profile: McpServerProfile,
  request: McpCallApproval,
  context: ToolContext,
  trace: McpCallTrace,
): Promise<McpCallFailure | undefined> {
  if (!mcpNeedsApproval(profile.toolApproval, request.readOnly)) return undefined;
  trace.approval = "asked";
  const decision = await input.approval.request(
    {
      chatSessionId: input.chatSessionId,
      callId: context.callId,
      serverId: profile.id,
      serverName: profile.name,
      ...request,
    },
    context.signal,
  );
  throwIfAborted(context);
  if (decision === "allow") return undefined;
  return mcpFailure(new McpError("mcp-call-declined", `${request.itemName} was not run.`));
}

/** Runs one server request and turns a thrown failure into a redacted tool failure. */
export async function invokeMcp(
  run: () => Promise<Record<string, unknown>>,
  secrets: readonly string[],
  context: ToolContext,
): Promise<{ ok: true; result: Record<string, unknown> } | McpCallFailure> {
  let result: Record<string, unknown>;
  try {
    result = await run();
  } catch (error) {
    throwIfAborted(context);
    const mcpError = isMcpError(error)
      ? error
      : new McpError("mcp-unreachable", error instanceof Error ? error.message : "");
    return mcpFailure(redactMcpError(mcpError, secrets));
  }
  throwIfAborted(context);
  return { ok: true, result };
}
