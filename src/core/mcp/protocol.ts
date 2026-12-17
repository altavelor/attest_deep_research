import {
  readMcpPromptSummaries,
  readMcpResourceSummaries,
  readMcpToolSummaries,
  type McpCatalogSnapshot,
  type McpPromptSummary,
  type McpResourceSummary,
  type McpToolSummary,
} from "./catalog";
import { isMcpError, MCP_ERROR_MESSAGES, McpError, redactMcpError } from "./errors";
import { MCP_STORED_TEXT_CHARS } from "./limits";
import { mcpSecretValues, type McpCheckError, type McpServerProfile } from "./profile";
import { clip, isRecord, nonEmptyString, type UnknownRecord } from "./values";

export const MCP_PROTOCOL_VERSION = "2025-11-25";
export const MCP_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  MCP_PROTOCOL_VERSION,
  "2025-06-18",
  "2025-03-26",
];

export type McpCheckOutcome =
  { ok: true; catalog: McpCatalogSnapshot } | { ok: false; error: McpCheckError };

export interface McpInitializeResult {
  protocolVersion: string;
  serverInfo: McpCatalogSnapshot["serverInfo"];
  instructions?: string;
  supports: McpCatalogSnapshot["supports"];
}

export interface McpPage<T> {
  items: T[];
  nextCursor?: string;
  cursorDropped?: boolean;
}

/** Builds a JSON-RPC 2.0 request. */
export function mcpRequest(
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };
}

/** Builds a JSON-RPC 2.0 notification, which carries no id. */
export function mcpNotification(
  method: string,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  return { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
}

/**
 * Splits a response body into JSON-RPC messages. A JSON body yields its object
 * or the elements of its array; an event stream yields the parsed `data` of each
 * event. Any other content type or malformed JSON raises `mcp-invalid-response`.
 */
export function parseMcpMessages(body: string, contentType: string): unknown[] {
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  if (mediaType === "application/json") return messagesFrom(parseJson(body));
  if (mediaType === "text/event-stream") {
    return eventData(body).flatMap((data) => messagesFrom(parseJson(data)));
  }
  throw new McpError("mcp-invalid-response", "Unexpected content type.");
}

/**
 * Finds the response to the request with the given id and returns its result.
 * A missing response or a non-object result raises `mcp-invalid-response`, and
 * so does an RPC error, with its code and unclipped server text that the caller
 * redacts and clips.
 */
export function mcpResultFor(messages: unknown[], id: number): Record<string, unknown> {
  const response = messages.find(
    (message): message is UnknownRecord =>
      isRecord(message) && message.id === id && !("method" in message),
  );
  if (!response) throw new McpError("mcp-invalid-response", "No response to the request.");
  if (isRecord(response.error)) {
    const serverMessage = typeof response.error.message === "string" ? response.error.message : "";
    const rpcCode = typeof response.error.code === "number" ? response.error.code : undefined;
    throw new McpError("mcp-invalid-response", serverMessage, {
      ...(rpcCode === undefined ? {} : { rpcCode }),
      serverMessage,
    });
  }
  if (!isRecord(response.result)) {
    throw new McpError("mcp-invalid-response", "The result is not an object.");
  }
  return response.result;
}

/** Reads an initialize result and rejects a protocol version this client does not speak. */
export function parseMcpInitialize(result: Record<string, unknown>): McpInitializeResult {
  const version = result.protocolVersion;
  if (typeof version !== "string" || !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(version)) {
    throw new McpError("mcp-protocol-unsupported", undefined, {
      protocolVersion: typeof version === "string" ? clip(version, 100) : "",
    });
  }
  const serverInfo = isRecord(result.serverInfo) ? result.serverInfo : {};
  const capabilities = isRecord(result.capabilities) ? result.capabilities : {};
  const instructions = storedText(result.instructions);
  return {
    protocolVersion: version,
    serverInfo: {
      name: storedText(nonEmptyString(serverInfo.name)) ?? "",
      ...optional("version", storedText(serverInfo.version)),
      ...optional("title", storedText(serverInfo.title)),
    },
    ...optional("instructions", instructions),
    supports: {
      tools: "tools" in capabilities,
      prompts: "prompts" in capabilities,
      resources: "resources" in capabilities,
    },
  };
}

/** Reads one `tools/list` page; safety hints count only when their annotation is strictly true. */
export function parseMcpToolsPage(result: Record<string, unknown>): McpPage<McpToolSummary> {
  const tools = Array.isArray(result.tools) ? result.tools : [];
  const flattened = tools.map((tool: unknown) => {
    if (!isRecord(tool)) return tool;
    const annotations = isRecord(tool.annotations) ? tool.annotations : {};
    return {
      ...tool,
      readOnlyHint: annotations.readOnlyHint === true,
      destructiveHint: annotations.destructiveHint === true,
    };
  });
  return page(readMcpToolSummaries(flattened), result);
}

/** Reads one `prompts/list` page. */
export function parseMcpPromptsPage(result: Record<string, unknown>): McpPage<McpPromptSummary> {
  return page(readMcpPromptSummaries(result.prompts), result);
}

/** Reads one `resources/list` page. */
export function parseMcpResourcesPage(
  result: Record<string, unknown>,
): McpPage<McpResourceSummary> {
  return page(readMcpResourceSummaries(result.resources), result);
}

/**
 * Applies a check outcome to a profile. Success stores the fresh catalog and
 * clears the error; failure records the error and keeps the last good catalog.
 */
export function applyMcpCheck(
  profile: McpServerProfile,
  outcome: McpCheckOutcome,
): McpServerProfile {
  if (!outcome.ok) return { ...profile, lastCheckError: outcome.error };
  const { lastCheckError: _cleared, ...rest } = profile;
  return { ...rest, catalog: outcome.catalog, catalogStale: false };
}

/**
 * Turns a failed check into an outcome whose message has the profile secrets
 * masked. An error that is not an MCP error reads as an unreachable server.
 */
export function mcpCheckFailure(
  profile: McpServerProfile,
  error: unknown,
  at: string,
): McpCheckOutcome & { ok: false } {
  const code = isMcpError(error) ? error.code : "mcp-unreachable";
  const message = isMcpError(error)
    ? redactMcpError(error, mcpSecretValues(profile)).message
    : MCP_ERROR_MESSAGES["mcp-unreachable"];
  return { ok: false, error: { code, message, at } };
}

function page<T>(items: T[], result: UnknownRecord): McpPage<T> {
  const cursor = nonEmptyString(result.nextCursor);
  if (cursor === undefined) return { items };
  return cursor.length <= MCP_STORED_TEXT_CHARS
    ? { items, nextCursor: cursor }
    : { items, cursorDropped: true };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new McpError("mcp-invalid-response", "The body is not valid JSON.");
  }
}

function messagesFrom(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) return [value];
  throw new McpError("mcp-invalid-response", "The body is not a JSON-RPC message.");
}

/** Collects the joined `data` lines of every server-sent event that has any. */
function eventData(body: string): string[] {
  const events: string[] = [];
  let data: string[] | undefined;
  const flush = () => {
    if (data) events.push(data.join("\n"));
    data = undefined;
  };
  for (const line of body.split(/\r\n|\r|\n/)) {
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data") continue;
    const value = colon < 0 ? "" : line.slice(colon + 1);
    (data ??= []).push(value.startsWith(" ") ? value.slice(1) : value);
  }
  flush();
  return events;
}

function storedText(value: unknown): string | undefined {
  return typeof value === "string" ? clip(value, MCP_STORED_TEXT_CHARS) : undefined;
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}
