import { readMcpCatalogSnapshot, type McpCatalogSnapshot } from "./catalog";
import { MCP_USAGE_CHARS } from "./limits";
import { mcpEmbedsByDefault, readMcpServerRole, type McpServerRole } from "./role";
import {
  clip,
  isRecord,
  nonEmptyString,
  parseUrl,
  uniqueStrings,
  type UnknownRecord,
} from "./values";

export type McpToolApproval = "ask" | "allow-read-only" | "allow-all";

export interface McpNameValue {
  name: string;
  value: string;
  secret: boolean;
}

export interface McpHttpTransport {
  kind: "streamable-http";
  url: string;
  headers: McpNameValue[];
}

export interface McpStdioTransport {
  kind: "stdio";
  command: string;
  args: string[];
  env: McpNameValue[];
  cwd?: string;
}

export type McpTransport = McpHttpTransport | McpStdioTransport;

export interface McpModelAccess {
  deniedTools: string[];
  deniedPrompts: string[];
  deniedResources: string[];
}

export interface McpCheckError {
  code: string;
  message: string;
  at: string;
}

export interface McpServerProfile {
  id: string;
  name: string;
  enabledByDefault: boolean;
  role: McpServerRole;
  usage: string;
  embedResults: boolean;
  transport: McpTransport;
  modelAccess: McpModelAccess;
  toolApproval: McpToolApproval;
  catalog?: McpCatalogSnapshot;
  catalogStale?: boolean;
  lastCheckError?: McpCheckError;
  createdAt: string;
  updatedAt: string;
}

export const MCP_TOOL_APPROVALS: readonly McpToolApproval[] = [
  "ask",
  "allow-read-only",
  "allow-all",
];

const REDACTED = "[redacted]";
const MIN_REDACTED_SECRET_LENGTH = 4;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Reads stored MCP server profiles from untrusted settings data. A malformed
 * profile is dropped on its own so the rest of the list survives, and every
 * nested field is copied into a fresh object with its default applied.
 */
export function readMcpServerProfiles(value: unknown): McpServerProfile[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  const profiles: McpServerProfile[] = [];
  for (const candidate of value) {
    const profile = isRecord(candidate) ? readProfile(candidate) : undefined;
    if (!profile || seenIds.has(profile.id)) continue;
    seenIds.add(profile.id);
    profiles.push(profile);
  }
  return profiles;
}

/** Returns the model access of a profile that denies nothing. */
export function emptyMcpModelAccess(): McpModelAccess {
  return { deniedTools: [], deniedPrompts: [], deniedResources: [] };
}

/**
 * Lists the non-empty header and environment values the profile marks as secret, and
 * for an HTTP endpoint the URL password, user name and query values.
 * A value with a leading auth scheme such as `Bearer` also contributes its token
 * alone, so a server echoing only the token is masked too.
 */
export function mcpSecretValues(profile: McpServerProfile): string[] {
  const entries =
    profile.transport.kind === "streamable-http"
      ? profile.transport.headers
      : profile.transport.env;
  const secrets = entries
    .filter((entry) => entry.secret && entry.value)
    .flatMap((entry) => {
      const token = /^[A-Za-z][\w-]*\s+(\S.*)$/.exec(entry.value)?.[1]?.trim();
      return token && token.length >= MIN_REDACTED_SECRET_LENGTH
        ? [entry.value, token]
        : [entry.value];
    });
  return profile.transport.kind === "streamable-http"
    ? [...secrets, ...urlSecretValues(profile.transport.url)]
    : secrets;
}

function urlSecretValues(url: string): string[] {
  try {
    const parsed = new URL(url);
    const values = [parsed.username, parsed.password, ...Array.from(parsed.searchParams.values())];
    return values.filter((value) => value.length >= MIN_REDACTED_SECRET_LENGTH);
  } catch {
    return [];
  }
}

/**
 * Replaces every occurrence of every secret in the text with a placeholder.
 * Secrets shorter than four characters are left alone so masking does not
 * shred ordinary words.
 */
export function redactMcpSecrets(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length >= MIN_REDACTED_SECRET_LENGTH)
    .sort((left, right) => right.length - left.length)
    .reduce((redacted, secret) => redacted.split(secret).join(REDACTED), text);
}

/**
 * Copies a profile for display in logs or diagnostics. Secret values are
 * replaced with a placeholder and the URL loses its user info and query.
 */
export function redactMcpServerProfile(profile: McpServerProfile): McpServerProfile {
  const redactEntries = (entries: McpNameValue[]): McpNameValue[] =>
    entries.map((entry) => (entry.secret ? { ...entry, value: REDACTED } : { ...entry }));
  const transport: McpTransport =
    profile.transport.kind === "streamable-http"
      ? {
          kind: "streamable-http",
          url: redactUrl(profile.transport.url),
          headers: redactEntries(profile.transport.headers),
        }
      : {
          ...profile.transport,
          args: [...profile.transport.args],
          env: redactEntries(profile.transport.env),
        };
  const secrets = mcpSecretValues(profile);
  return {
    ...profile,
    transport,
    ...(profile.lastCheckError
      ? {
          lastCheckError: {
            ...profile.lastCheckError,
            message: redactMcpSecrets(profile.lastCheckError.message, secrets),
          },
        }
      : {}),
  };
}

/** Tells whether the transport can run on the current platform. */
export function mcpTransportAvailable(kind: McpTransport["kind"], desktop: boolean): boolean {
  return kind === "streamable-http" || desktop;
}

/** Tells whether the URL sends requests unencrypted to a host other than this machine. */
export function isInsecureMcpUrl(url: string): boolean {
  const parsed = parseUrl(url.trim());
  return parsed?.protocol === "http:" && !LOCAL_HOSTS.has(parsed.hostname.toLowerCase());
}

function readProfile(value: UnknownRecord): McpServerProfile | undefined {
  const id = nonEmptyString(value.id);
  const name = nonEmptyString(value.name);
  const transport = readTransport(value.transport);
  if (id === undefined || name === undefined || !transport) return undefined;
  const catalog = readMcpCatalogSnapshot(value.catalog);
  const lastCheckError = readCheckError(value.lastCheckError);
  const role = readMcpServerRole(value.role);
  return {
    id,
    name,
    enabledByDefault: value.enabledByDefault === true,
    role,
    usage: typeof value.usage === "string" ? clip(value.usage, MCP_USAGE_CHARS) : "",
    embedResults:
      typeof value.embedResults === "boolean" ? value.embedResults : mcpEmbedsByDefault(role),
    transport,
    modelAccess: readModelAccess(value.modelAccess),
    toolApproval: MCP_TOOL_APPROVALS.includes(value.toolApproval as McpToolApproval)
      ? (value.toolApproval as McpToolApproval)
      : "ask",
    ...(catalog ? { catalog } : {}),
    ...(value.catalogStale === true ? { catalogStale: true } : {}),
    ...(lastCheckError ? { lastCheckError } : {}),
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
  };
}

function readTransport(value: unknown): McpTransport | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "streamable-http") {
    const url = nonEmptyString(value.url)?.trim();
    const protocol = url === undefined ? undefined : parseUrl(url)?.protocol;
    if (protocol !== "http:" && protocol !== "https:") return undefined;
    return { kind: "streamable-http", url: url as string, headers: readNameValues(value.headers) };
  }
  if (value.kind === "stdio") {
    const command = nonEmptyString(value.command)?.trim();
    if (command === undefined) return undefined;
    const cwd = nonEmptyString(value.cwd);
    return {
      kind: "stdio",
      command,
      args: Array.isArray(value.args)
        ? value.args.filter((arg): arg is string => typeof arg === "string")
        : [],
      env: readNameValues(value.env),
      ...(cwd ? { cwd } : {}),
    };
  }
  return undefined;
}

function readNameValues(value: unknown): McpNameValue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    isRecord(entry) && typeof entry.name === "string"
      ? [
          {
            name: entry.name,
            value: typeof entry.value === "string" ? entry.value : "",
            secret: entry.secret === true,
          },
        ]
      : [],
  );
}

function readModelAccess(value: unknown): McpModelAccess {
  const access = isRecord(value) ? value : {};
  return {
    deniedTools: uniqueStrings(access.deniedTools),
    deniedPrompts: uniqueStrings(access.deniedPrompts),
    deniedResources: uniqueStrings(access.deniedResources),
  };
}

function readCheckError(value: unknown): McpCheckError | undefined {
  if (!isRecord(value) || typeof value.code !== "string" || typeof value.message !== "string") {
    return undefined;
  }
  return {
    code: value.code,
    message: value.message,
    at: typeof value.at === "string" ? value.at : "",
  };
}

function redactUrl(url: string): string {
  const parsed = parseUrl(url);
  if (!parsed) return url;
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
