import type { McpItemKind } from "./access";
import type { ChatMcpServer } from "./chatServers";
import { revealMcpHiddenChars } from "./display";
import { MCP_DIAGNOSTIC_CALLS_LIMIT, MCP_DIAGNOSTIC_TEXT_CHARS } from "./limits";
import {
  mcpSecretValues,
  redactMcpSecrets,
  type McpToolApproval,
  type McpTransport,
} from "./profile";
import { clip, parseUrl } from "./values";

export interface McpServerDiagnostics {
  id: string;
  name: string;
  transport: "streamable-http" | "stdio";
  endpoint: string;
  enabledInChat: boolean;
  offeredTools: number;
  protocolVersion?: string;
  catalogCheckedAt?: string;
  lastErrorCode?: string;
  toolApproval: McpToolApproval;
}

export interface McpCallDiagnostics {
  server: string;
  item: string;
  itemKind: McpItemKind;
  durationMs: number;
  ok: boolean;
  errorCode?: string;
  approval: "none" | "asked";
}

export interface McpDiagnostics {
  servers: McpServerDiagnostics[];
  calls: McpCallDiagnostics[];
  omittedTools: number;
}

export const MCP_OMITTED_CALLS_ITEM = "…";

/** Makes server- or model-supplied text safe for a shared report: hidden characters revealed, secrets masked, length clipped. */
export function mcpDiagnosticText(text: string, secrets: readonly string[]): string {
  return clip(redactMcpSecrets(revealMcpHiddenChars(text), secrets), MCP_DIAGNOSTIC_TEXT_CHARS);
}

/**
 * Names where a server lives without anything that may carry a credential. An HTTP server
 * keeps only its scheme, host and port; a local process keeps only its executable's base name.
 */
export function mcpEndpointLabel(transport: McpTransport, secrets: readonly string[]): string {
  if (transport.kind === "streamable-http") {
    const url = parseUrl(transport.url.trim());
    const origin = url && url.origin !== "null" ? url.origin : "";
    return mcpDiagnosticText(origin, secrets);
  }
  return mcpDiagnosticText(executableBaseName(transport.command), secrets);
}

/** Takes the first whitespace-separated token of a command line, or its quoted path, and keeps its base name. */
function executableBaseName(command: string): string {
  const trimmed = command.trim();
  const quoted = /^(["'])(.*?)\1/u.exec(trimmed);
  const executable = quoted ? quoted[2]! : (trimmed.split(/\s/u)[0] ?? "");
  return executable.split(/[\\/]/u).at(-1) ?? "";
}

/** Summarises one chat server for the diagnostic report without headers, environment, arguments or catalog text. */
export function mcpServerDiagnostics(
  server: ChatMcpServer,
  offeredTools: number,
): McpServerDiagnostics {
  const { profile } = server;
  const secrets = mcpSecretValues(profile);
  const text = (value: string) => mcpDiagnosticText(value, secrets);
  return {
    id: text(profile.id),
    name: text(profile.name),
    transport: profile.transport.kind,
    endpoint: mcpEndpointLabel(profile.transport, secrets),
    enabledInChat: server.enabled,
    offeredTools,
    ...(profile.catalog ? { protocolVersion: text(profile.catalog.protocolVersion) } : {}),
    ...(profile.catalog ? { catalogCheckedAt: text(profile.catalog.checkedAt) } : {}),
    ...(profile.lastCheckError ? { lastErrorCode: text(profile.lastCheckError.code) } : {}),
    toolApproval: profile.toolApproval,
  };
}

/**
 * Keeps the bounded call log of one turn. Past the limit an extra last entry with an empty server
 * only counts the calls that were not kept, and every snapshot is a fresh copy.
 */
export class McpCallLog {
  private readonly entries: McpCallDiagnostics[] = [];
  private omitted = 0;

  record(entry: McpCallDiagnostics): void {
    if (this.entries.length < MCP_DIAGNOSTIC_CALLS_LIMIT) this.entries.push({ ...entry });
    else this.omitted += 1;
  }

  snapshot(): McpCallDiagnostics[] {
    const kept = this.entries.map((entry) => ({ ...entry }));
    if (this.omitted === 0) return kept;
    return [
      ...kept,
      {
        server: "",
        item: `${MCP_OMITTED_CALLS_ITEM} ${this.omitted} more`,
        itemKind: "tool",
        durationMs: 0,
        ok: true,
        approval: "none",
      },
    ];
  }
}

/** Tells whether a logged call entry is the summary that counts calls past the limit. */
export function isMcpOmittedCallsEntry(entry: McpCallDiagnostics): boolean {
  return entry.server === "" && entry.item.startsWith(MCP_OMITTED_CALLS_ITEM);
}
