import {
  emptyMcpModelAccess,
  mcpEmbedsByDefault,
  type McpNameValue,
  type McpServerProfile,
  type McpServerRole,
  type McpToolApproval,
  type McpTransport,
} from "@core/mcp";

export interface McpProfileDraft {
  name: string;
  role: McpServerRole;
  usage: string;
  embedResults: boolean;
  kind: McpTransport["kind"];
  url: string;
  headers: McpNameValue[];
  command: string;
  argsText: string;
  env: McpNameValue[];
  cwd: string;
  toolApproval: McpToolApproval;
}

const AUTHORIZATION_HEADER = "authorization";

/** Fills the editable form state from a stored profile or from empty defaults. */
export function draftFromProfile(profile?: McpServerProfile): McpProfileDraft {
  const transport = profile?.transport;
  return {
    name: profile?.name ?? "",
    role: profile?.role ?? "actions",
    usage: profile?.usage ?? "",
    embedResults: profile?.embedResults ?? mcpEmbedsByDefault("actions"),
    kind: transport?.kind ?? "streamable-http",
    url: transport?.kind === "streamable-http" ? transport.url : "",
    headers: transport?.kind === "streamable-http" ? copyEntries(transport.headers) : [],
    command: transport?.kind === "stdio" ? transport.command : "",
    argsText: transport?.kind === "stdio" ? transport.args.join("\n") : "",
    env: transport?.kind === "stdio" ? copyEntries(transport.env) : [],
    cwd: transport?.kind === "stdio" ? (transport.cwd ?? "") : "",
    toolApproval: profile?.toolApproval ?? "ask",
  };
}

/**
 * Sets the bearer token as a secret Authorization header, replacing an
 * existing one; an empty token removes the header.
 */
export function applyBearerToken(headers: McpNameValue[], token: string): McpNameValue[] {
  const others = headers.filter(
    (header) => header.name.trim().toLowerCase() !== AUTHORIZATION_HEADER,
  );
  const trimmed = token.trim();
  return trimmed
    ? [...others, { name: "Authorization", value: `Bearer ${trimmed}`, secret: true }]
    : others;
}

/**
 * Builds a whole new profile from the form. Entries without a name are dropped,
 * and the check results and model access of the previous record carry over.
 */
export function buildProfileFromDraft(
  draft: McpProfileDraft,
  id: string,
  now: string,
  previous?: McpServerProfile,
): McpServerProfile {
  const transport: McpTransport =
    draft.kind === "streamable-http"
      ? { kind: "streamable-http", url: draft.url.trim(), headers: namedEntries(draft.headers) }
      : {
          kind: "stdio",
          command: draft.command.trim(),
          args: draft.argsText
            .split("\n")
            .map((arg) => arg.trim())
            .filter(Boolean),
          env: namedEntries(draft.env),
          ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
        };
  return {
    id,
    name: draft.name.trim(),
    enabledByDefault: previous?.enabledByDefault ?? true,
    role: draft.role,
    usage: draft.usage.trim(),
    embedResults: draft.embedResults,
    transport,
    modelAccess: previous?.modelAccess ?? emptyMcpModelAccess(),
    toolApproval: draft.toolApproval,
    ...(previous?.catalog ? { catalog: previous.catalog } : {}),
    ...(previous?.catalogStale ? { catalogStale: true } : {}),
    ...(previous?.lastCheckError ? { lastCheckError: previous.lastCheckError } : {}),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
}

function copyEntries(entries: McpNameValue[]): McpNameValue[] {
  return entries.map((entry) => ({ ...entry }));
}

function namedEntries(entries: McpNameValue[]): McpNameValue[] {
  return entries
    .filter((entry) => entry.name.trim())
    .map((entry) => ({ name: entry.name.trim(), value: entry.value, secret: entry.secret }));
}
