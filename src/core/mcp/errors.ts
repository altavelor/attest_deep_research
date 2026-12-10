import { redactMcpSecrets } from "./profile";
import { clip } from "./values";

export type McpErrorCode =
  | "mcp-unreachable"
  | "mcp-unauthorized"
  | "mcp-timeout"
  | "mcp-protocol-unsupported"
  | "mcp-invalid-response"
  | "mcp-platform-unsupported"
  | "mcp-launch-not-confirmed"
  | "mcp-tool-error"
  | "mcp-call-declined"
  | "mcp-item-not-permitted";

export const MCP_ERROR_MESSAGES: Record<McpErrorCode, string> = {
  "mcp-unreachable": "The MCP server is unreachable.",
  "mcp-unauthorized": "The MCP server rejected the credentials.",
  "mcp-timeout": "The MCP server did not answer in time.",
  "mcp-protocol-unsupported": "The MCP server uses an unsupported protocol version.",
  "mcp-invalid-response": "The MCP server returned an invalid response.",
  "mcp-platform-unsupported": "This MCP server is not available on this device.",
  "mcp-launch-not-confirmed":
    "This MCP server command has not been allowed to start on this device.",
  "mcp-tool-error": "The MCP tool reported an error.",
  "mcp-call-declined": "The user declined this MCP call.",
  "mcp-item-not-permitted": "This MCP item is not permitted.",
};

export const MCP_ERROR_DETAIL_CHARS = 500;

/**
 * An MCP failure with a stable code; the message starts with the code's English
 * text. Server detail is kept whole here: `redactMcpError` masks secrets first
 * and clips afterwards, so a secret is never cut into an unmasked fragment.
 */
export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: McpErrorCode, detail?: string, details?: Record<string, unknown>) {
    const extra = detail?.trim() ? ` ${detail.trim()}` : "";
    super(`${MCP_ERROR_MESSAGES[code]}${extra}`);
    this.name = "McpError";
    this.code = code;
    if (details) this.details = details;
  }
}

/** Tells whether a value is an MCP error. */
export function isMcpError(value: unknown): value is McpError {
  return value instanceof McpError;
}

/**
 * Copies an MCP error with every secret masked in its message and in the
 * string values of its details. Non-string detail values are kept only when
 * they are numbers or booleans.
 */
export function redactMcpError(error: McpError, secrets: readonly string[]): McpError {
  let details: Record<string, unknown> | undefined;
  if (error.details) {
    details = {};
    for (const [key, value] of Object.entries(error.details)) {
      if (typeof value === "string") {
        details[key] = clip(redactMcpSecrets(value, secrets), MCP_ERROR_DETAIL_CHARS);
      } else if (typeof value === "number" || typeof value === "boolean") {
        details[key] = value;
      }
    }
  }
  const redacted = new McpError(error.code, undefined, details);
  redacted.message = clip(
    redactMcpSecrets(error.message, secrets),
    MCP_ERROR_MESSAGES[error.code].length + 1 + MCP_ERROR_DETAIL_CHARS,
  );
  return redacted;
}
