import {
  isMcpError,
  MCP_CALL_TIMEOUT_MS,
  MCP_RESPONSE_BYTES,
  MCP_STOP_TIMEOUT_MS,
  McpError,
  parseMcpMessages,
  redactMcpError,
  type McpHttpTransport,
} from "@core/mcp";
import { isRecord } from "@shared";

import { withMcpDeadline } from "./deadline";
import type { McpTransportSession } from "./types";

export interface StreamableHttpTransportOptions {
  transport: McpHttpTransport;
  fetch: typeof fetch;
  secrets: readonly string[];
  timeoutMs?: number;
}

const RESERVED_HEADERS = new Set([
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
]);
const SESSION_ID_PATTERN = /^[\x21-\x7e]{1,1024}$/;

/**
 * Talks to one MCP server over Streamable HTTP: every message is a POST whose
 * answer is JSON or an event stream. It remembers the session id and protocol
 * version from `initialize` and turns every failure into a redacted `McpError`.
 */
export class StreamableHttpTransport implements McpTransportSession {
  private sessionId?: string;
  private protocolVersion?: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: StreamableHttpTransportOptions) {
    this.timeoutMs = options.timeoutMs ?? MCP_CALL_TIMEOUT_MS;
  }

  async send(message: Record<string, unknown>, signal: AbortSignal): Promise<unknown[]> {
    const response = await this.post(message, signal);
    const body = await this.readBody(response);
    const messages = this.guard(() =>
      parseMcpMessages(body, response.headers.get("content-type") ?? ""),
    );
    if (message.method === "initialize") this.rememberSession(response, messages, message.id);
    return messages;
  }

  async notify(message: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.post(message, signal);
  }

  async close(): Promise<void> {
    if (this.sessionId === undefined) return;
    try {
      await withMcpDeadline(undefined, MCP_STOP_TIMEOUT_MS, (signal) =>
        this.options.fetch(this.options.transport.url, {
          method: "DELETE",
          headers: this.headers(),
          signal,
        }),
      );
    } catch {
      return;
    } finally {
      this.sessionId = undefined;
    }
  }

  private async post(message: Record<string, unknown>, signal: AbortSignal | undefined) {
    const sentSessionId = this.sessionId;
    const headers = this.headers();
    const response = await withMcpDeadline(signal, this.timeoutMs, async (inner) => {
      try {
        return await this.options.fetch(this.options.transport.url, {
          method: "POST",
          headers,
          body: JSON.stringify(message),
          signal: inner,
        });
      } catch (error) {
        if (inner.aborted) throw inner.reason;
        throw this.redact(new McpError("mcp-unreachable", errorText(error)));
      }
    });
    if (response.ok) return response;
    if (response.status === 404 && sentSessionId !== undefined) {
      throw new McpError("mcp-invalid-response", undefined, { status: 404, sessionExpired: true });
    }
    throw this.redact(await statusError(response));
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const header of this.options.transport.headers) {
      const name = header.name.trim();
      if (name && !RESERVED_HEADERS.has(name.toLowerCase())) headers[name] = header.value;
    }
    headers["Content-Type"] = "application/json";
    headers["Accept"] = "application/json, text/event-stream";
    if (this.protocolVersion) headers["MCP-Protocol-Version"] = this.protocolVersion;
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    return headers;
  }

  private async readBody(response: Response): Promise<string> {
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MCP_RESPONSE_BYTES) throw this.tooLarge();
    let bytes: ArrayBuffer;
    try {
      bytes = await response.arrayBuffer();
    } catch (error) {
      throw this.redact(new McpError("mcp-unreachable", errorText(error)));
    }
    if (bytes.byteLength > MCP_RESPONSE_BYTES) throw this.tooLarge();
    return new TextDecoder().decode(bytes);
  }

  private rememberSession(response: Response, messages: unknown[], id: unknown): void {
    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId && SESSION_ID_PATTERN.test(sessionId)) this.sessionId = sessionId;
    const answer = messages.find((candidate) => isRecord(candidate) && candidate.id === id);
    const result = isRecord(answer) && isRecord(answer.result) ? answer.result : undefined;
    if (
      typeof result?.protocolVersion === "string" &&
      SESSION_ID_PATTERN.test(result.protocolVersion)
    ) {
      this.protocolVersion = result.protocolVersion;
    }
  }

  private guard<T>(read: () => T): T {
    try {
      return read();
    } catch (error) {
      throw isMcpError(error)
        ? this.redact(error)
        : this.redact(new McpError("mcp-invalid-response"));
    }
  }

  private tooLarge(): McpError {
    return new McpError("mcp-invalid-response", "The response is too large.");
  }

  private redact(error: McpError): McpError {
    return redactMcpError(error, this.options.secrets);
  }
}

async function statusError(response: Response): Promise<McpError> {
  const status = response.status;
  const body = await errorBody(response);
  if (status === 401 || status === 403) {
    const oauth = (response.headers.get("www-authenticate") ?? "").includes("resource_metadata");
    const detail = oauth ? `The server requires OAuth sign-in. ${body}` : body;
    return new McpError("mcp-unauthorized", detail, { status, ...(oauth ? { oauth } : {}) });
  }
  return new McpError(status >= 500 ? "mcp-unreachable" : "mcp-invalid-response", body, {
    status,
  });
}

/** Reads the whole error body, bounded by the response limit; it is redacted before it is clipped. */
async function errorBody(response: Response): Promise<string> {
  try {
    const bytes = await response.arrayBuffer();
    return new TextDecoder().decode(bytes.slice(0, MCP_RESPONSE_BYTES));
  } catch {
    return "";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "";
}
