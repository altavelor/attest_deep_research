import type {
  McpCatalogSnapshot,
  McpPromptSummary,
  McpResourceSummary,
  McpToolSummary,
} from "./catalog";
import { MCP_STORED_TEXT_CHARS } from "./limits";
import type { McpModelAccess, McpServerProfile, McpTransport } from "./profile";
import { clip, isRecord } from "./values";

export type McpItemKind = "tool" | "prompt" | "resource";

export interface McpSchemaParameter {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

export const MCP_ITEM_KINDS: readonly McpItemKind[] = ["tool", "prompt", "resource"];

const DENIED_FIELD = {
  tool: "deniedTools",
  prompt: "deniedPrompts",
  resource: "deniedResources",
} as const satisfies Record<McpItemKind, keyof McpModelAccess>;

/** Returns the key a denial list stores for a catalog item: the URI of a resource, else its name. */
export function mcpItemKey(
  kind: McpItemKind,
  item: McpToolSummary | McpPromptSummary | McpResourceSummary,
): string {
  return kind === "resource" ? (item as McpResourceSummary).uri : item.name;
}

/** Lists the keys of every catalog item of one kind, in catalog order. */
export function mcpCatalogKeys(catalog: McpCatalogSnapshot, kind: McpItemKind): string[] {
  return catalogItems(catalog, kind).map((item) => mcpItemKey(kind, item));
}

/** Tells whether the model may use the item; an item missing from the denial list is allowed. */
export function isMcpItemAllowed(access: McpModelAccess, kind: McpItemKind, key: string): boolean {
  return !access[DENIED_FIELD[kind]].includes(key);
}

/** Returns a new access record with one item allowed or denied. */
export function setMcpItemAllowed(
  access: McpModelAccess,
  kind: McpItemKind,
  key: string,
  allowed: boolean,
): McpModelAccess {
  return setAllMcpItemsAllowed(access, kind, [key], allowed);
}

/**
 * Returns a new access record with every given key of one kind allowed or denied.
 * Other kinds are copied unchanged, and the denial list keeps no duplicates.
 */
export function setAllMcpItemsAllowed(
  access: McpModelAccess,
  kind: McpItemKind,
  keys: readonly string[],
  allowed: boolean,
): McpModelAccess {
  const field = DENIED_FIELD[kind];
  const changed = new Set(keys);
  const denied = allowed
    ? access[field].filter((key) => !changed.has(key))
    : [...new Set([...access[field], ...keys])];
  return { ...copyAccess(access), [field]: denied };
}

/** Keeps in each denial list only the keys the catalog still lists for that kind. */
export function pruneMcpModelAccess(
  access: McpModelAccess,
  catalog: McpCatalogSnapshot,
): McpModelAccess {
  const pruned = copyAccess(access);
  for (const kind of MCP_ITEM_KINDS) {
    const present = new Set(mcpCatalogKeys(catalog, kind));
    pruned[DENIED_FIELD[kind]] = access[DENIED_FIELD[kind]].filter((key) => present.has(key));
  }
  return pruned;
}

/** Counts the allowed and all catalog items of each kind; a profile without a catalog has none. */
export function summarizeMcpAccess(
  profile: McpServerProfile,
): Record<McpItemKind, { allowed: number; total: number }> {
  const summary = {} as Record<McpItemKind, { allowed: number; total: number }>;
  for (const kind of MCP_ITEM_KINDS) {
    const keys = profile.catalog ? mcpCatalogKeys(profile.catalog, kind) : [];
    summary[kind] = {
      allowed: keys.filter((key) => isMcpItemAllowed(profile.modelAccess, kind, key)).length,
      total: keys.length,
    };
  }
  return summary;
}

/**
 * Identifies the server a transport reaches: its kind plus the URL, or the
 * command, arguments and working directory. Headers and environment values
 * are left out, so a new token does not mark the catalog outdated.
 */
export function mcpTransportFingerprint(transport: McpTransport): string {
  return JSON.stringify(
    transport.kind === "streamable-http"
      ? [transport.kind, transport.url]
      : [transport.kind, transport.command, transport.args, transport.cwd ?? ""],
  );
}

/**
 * Lists the top-level parameters of an untrusted input schema. Nested schemas
 * are not opened, and a schema without an object of properties has none.
 */
export function describeMcpSchema(schema: Record<string, unknown>): McpSchemaParameter[] {
  const properties = isRecord(schema) ? schema.properties : undefined;
  if (!isRecord(properties)) return [];
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((name): name is string => typeof name === "string")
      : [],
  );
  return Object.keys(properties).map((name) => {
    const property = properties[name];
    const description =
      isRecord(property) && typeof property.description === "string"
        ? clip(property.description, MCP_STORED_TEXT_CHARS)
        : undefined;
    return {
      name: clip(name, MCP_STORED_TEXT_CHARS),
      type: schemaType(property),
      required: required.has(name),
      ...(description ? { description } : {}),
    };
  });
}

function schemaType(property: unknown): string {
  if (!isRecord(property)) return "any";
  if (Array.isArray(property.enum)) return "enum";
  const type: unknown = Array.isArray(property.type) ? property.type[0] : property.type;
  return typeof type === "string" ? clip(type, MCP_STORED_TEXT_CHARS) : "any";
}

function catalogItems(
  catalog: McpCatalogSnapshot,
  kind: McpItemKind,
): Array<McpToolSummary | McpPromptSummary | McpResourceSummary> {
  if (kind === "tool") return catalog.tools;
  return kind === "prompt" ? catalog.prompts : catalog.resources;
}

function copyAccess(access: McpModelAccess): McpModelAccess {
  return {
    deniedTools: [...access.deniedTools],
    deniedPrompts: [...access.deniedPrompts],
    deniedResources: [...access.deniedResources],
  };
}
