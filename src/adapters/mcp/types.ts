export interface McpTransportSession {
  send(message: Record<string, unknown>, signal: AbortSignal): Promise<unknown[]>;
  notify(message: Record<string, unknown>, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export interface McpRequestLogEntry {
  url: string;
  method: string;
  status: number;
  statusText: string;
  durationMs: number;
  stderr?: string;
}

export interface McpRequestLog {
  logResponse(entry: McpRequestLogEntry): void;
}
