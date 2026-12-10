import { MCP_CATALOG_ITEMS_LIMIT, MCP_SCHEMA_JSON_CHARS, MCP_STORED_TEXT_CHARS } from "./limits";
import { clip, isRecord, nonEmptyString, type UnknownRecord } from "./values";

export interface McpToolSummary {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface McpPromptSummary {
  name: string;
  title?: string;
  description?: string;
  arguments: { name: string; description?: string; required: boolean }[];
}

export interface McpResourceSummary {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpCatalogSnapshot {
  protocolVersion: string;
  serverInfo: { name: string; version?: string; title?: string };
  instructions?: string;
  supports: { tools: boolean; prompts: boolean; resources: boolean };
  tools: McpToolSummary[];
  prompts: McpPromptSummary[];
  resources: McpResourceSummary[];
  truncated: boolean;
  checkedAt: string;
}

/**
 * Reads a stored or received catalog snapshot. Invalid items are dropped one by
 * one, strings and lists are cut to the catalog limits, and an oversized input
 * schema is replaced with an empty object schema.
 */
export function readMcpCatalogSnapshot(value: unknown): McpCatalogSnapshot | undefined {
  if (!isRecord(value) || !isRecord(value.serverInfo) || !isRecord(value.supports)) {
    return undefined;
  }
  const protocolVersion = storedText(value.protocolVersion);
  const serverName = storedText(value.serverInfo.name);
  const checkedAt = storedText(value.checkedAt);
  if (protocolVersion === undefined || serverName === undefined || checkedAt === undefined) {
    return undefined;
  }
  return {
    protocolVersion,
    serverInfo: {
      name: serverName,
      ...optionalText("version", value.serverInfo.version),
      ...optionalText("title", value.serverInfo.title),
    },
    ...optionalText("instructions", value.instructions),
    supports: {
      tools: value.supports.tools === true,
      prompts: value.supports.prompts === true,
      resources: value.supports.resources === true,
    },
    tools: readItems(value.tools, readTool),
    prompts: readItems(value.prompts, readPrompt),
    resources: readItems(value.resources, readResource),
    truncated: value.truncated === true,
    checkedAt,
  };
}

/** Reads untrusted tool summaries, dropping each malformed item alone. */
export function readMcpToolSummaries(value: unknown): McpToolSummary[] {
  return readItems(value, readTool);
}

/** Reads untrusted prompt summaries, dropping each malformed item alone. */
export function readMcpPromptSummaries(value: unknown): McpPromptSummary[] {
  return readItems(value, readPrompt);
}

/** Reads untrusted resource summaries, dropping each malformed item alone. */
export function readMcpResourceSummaries(value: unknown): McpResourceSummary[] {
  return readItems(value, readResource);
}

function readItems<T>(value: unknown, read: (item: UnknownRecord) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const items: T[] = [];
  for (const candidate of value) {
    if (items.length >= MCP_CATALOG_ITEMS_LIMIT) break;
    const item = isRecord(candidate) ? read(candidate) : undefined;
    if (item) items.push(item);
  }
  return items;
}

function readTool(item: UnknownRecord): McpToolSummary | undefined {
  const name = storedName(item.name);
  if (name === undefined) return undefined;
  return {
    name,
    ...optionalText("title", item.title),
    ...optionalText("description", item.description),
    inputSchema: boundMcpSchema(item.inputSchema),
    readOnlyHint: item.readOnlyHint === true,
    destructiveHint: item.destructiveHint === true,
  };
}

function readPrompt(item: UnknownRecord): McpPromptSummary | undefined {
  const name = storedName(item.name);
  if (name === undefined) return undefined;
  return {
    name,
    ...optionalText("title", item.title),
    ...optionalText("description", item.description),
    arguments: readItems(item.arguments, (argument) => {
      const argumentName = storedName(argument.name);
      if (argumentName === undefined) return undefined;
      return {
        name: argumentName,
        ...optionalText("description", argument.description),
        required: argument.required === true,
      };
    }),
  };
}

function readResource(item: UnknownRecord): McpResourceSummary | undefined {
  const uri = storedName(item.uri);
  const name = storedName(item.name);
  if (uri === undefined || name === undefined) return undefined;
  const size = item.size;
  return {
    uri,
    name,
    ...optionalText("title", item.title),
    ...optionalText("description", item.description),
    ...optionalText("mimeType", item.mimeType),
    ...(typeof size === "number" && Number.isFinite(size) && size >= 0 ? { size } : {}),
  };
}

const SCHEMA_MAX_DEPTH = 64;
const SCHEMA_MAX_NODES = 10_000;

/** Copies an untrusted input schema when it fits the depth, node and JSON size budget; otherwise yields a bare object schema. */
export function boundMcpSchema(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !withinSchemaBudget(value)) return { type: "object" };
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return { type: "object" };
  }
  return json.length > MCP_SCHEMA_JSON_CHARS
    ? { type: "object" }
    : (JSON.parse(json) as Record<string, unknown>);
}

/** Walks the schema without recursion and fails once it is too deep or has too many nodes. */
function withinSchemaBudget(root: UnknownRecord): boolean {
  const pending: Array<{ node: unknown; depth: number }> = [{ node: root, depth: 0 }];
  let nodes = 0;
  while (pending.length > 0) {
    const { node, depth } = pending.pop()!;
    nodes += 1;
    if (nodes > SCHEMA_MAX_NODES || depth > SCHEMA_MAX_DEPTH) return false;
    if (typeof node === "object" && node !== null) {
      for (const child of Object.values(node)) pending.push({ node: child, depth: depth + 1 });
    }
  }
  return true;
}

function storedName(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text === undefined ? undefined : clip(text, MCP_STORED_TEXT_CHARS);
}

function storedText(value: unknown): string | undefined {
  return typeof value === "string" ? clip(value, MCP_STORED_TEXT_CHARS) : undefined;
}

function optionalText<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const text = storedText(value);
  return text === undefined ? {} : ({ [key]: text } as Record<K, string>);
}
