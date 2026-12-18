import type { Tool } from "@core/agent";
import type {
  McpCatalogSnapshot,
  McpDiagnostics,
  McpItemKind,
  McpServerProfile,
  McpTurnSource,
} from "@core/mcp";

export interface McpClientPort {
  inspect(profile: McpServerProfile, signal: AbortSignal): Promise<McpCatalogSnapshot>;
  callTool(
    profile: McpServerProfile,
    toolName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>;
  getPrompt(
    profile: McpServerProfile,
    name: string,
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>;
  readResource(
    profile: McpServerProfile,
    uri: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>;
  release(profileId: string): Promise<void>;
  dispose(): Promise<void>;
}

export interface McpApprovalRequest {
  chatSessionId: string;
  callId: string;
  serverId: string;
  serverName: string;
  itemKind: McpItemKind;
  itemName: string;
  itemTitle?: string;
  arguments: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
}

export type McpApprovalDecision = "allow" | "decline";

export interface McpApprovalPort {
  request(request: McpApprovalRequest, signal: AbortSignal): Promise<McpApprovalDecision>;
}

export interface McpTurnToolset {
  tools: Tool[];
  sources(): readonly McpTurnSource[];
  fullResult(callId: string): { text: string; args: Record<string, unknown> } | undefined;
  labelOf(name: string, args?: Record<string, unknown>): string | undefined;
  diagnostics(): McpDiagnostics;
}

export interface McpChildProcess {
  write(line: string): void;
  onStdoutLine(listener: (line: string) => void): void;
  onStderr(listener: (chunk: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(force: boolean): void;
}

export interface McpProcessLauncher {
  spawn(
    command: string,
    args: readonly string[],
    options: { env: Record<string, string>; cwd?: string },
  ): McpChildProcess;
}

export interface McpLaunchTrustPort {
  isConfirmed(profileId: string, digest: string): boolean;
  confirm(profileId: string, digest: string): void;
  forget(profileId: string): void;
}
