import {
  MCP_RESPONSE_BYTES,
  MCP_RESTART_BACKOFF_MS,
  MCP_STDERR_LOG_CHARS,
  MCP_STOP_TIMEOUT_MS,
  McpError,
  mcpEffectiveEnv,
  mcpEndpointLabel,
  redactMcpError,
  type McpStdioTransport,
} from "@core/mcp";
import type { McpChildProcess, McpProcessLauncher } from "@application/ports";
import { isRecord, scheduleTimeout, toError, type ScheduledTimeout } from "@shared";

import { McpStderrBuffer } from "./stderrBuffer";
import type { McpRequestLog, McpTransportSession } from "./types";

export interface McpRestartGate {
  blockedUntil: number;
}

export interface StdioTransportOptions {
  transport: McpStdioTransport;
  launcher: McpProcessLauncher;
  secrets: readonly string[];
  restart?: McpRestartGate;
  log?: McpRequestLog;
  now?: () => number;
}

interface PendingRequest {
  resolve(message: Record<string, unknown>): void;
  reject(error: unknown): void;
}

type ProcessState = "idle" | "running" | "exited" | "closed";

const PATH_HINT =
  "If the command is not found, enter its full path: an app started from the desktop has a shorter PATH than a terminal.";

/**
 * Talks to one local MCP server process over newline-delimited JSON-RPC on stdin and stdout.
 * The process starts on the first request exactly as the profile stores it, without a shell;
 * a process that ended is never restarted by this session, and a restart gate shared per
 * profile keeps a crashing server from being spawned again within the back-off window.
 */
export class StdioTransport implements McpTransportSession {
  private child?: McpChildProcess;
  private state: ProcessState = "idle";
  private readonly pending = new Map<unknown, PendingRequest>();
  private readonly stderr: McpStderrBuffer;
  private readonly label: string;
  private stopTimer?: ScheduledTimeout;

  constructor(private readonly options: StdioTransportOptions) {
    this.stderr = new McpStderrBuffer(MCP_STDERR_LOG_CHARS, options.secrets);
    this.label = mcpEndpointLabel(options.transport, options.secrets);
  }

  send(message: Record<string, unknown>, signal: AbortSignal): Promise<unknown[]> {
    if (signal.aborted) return Promise.reject(toError(signal.reason));
    let child: McpChildProcess;
    try {
      child = this.start();
    } catch (error) {
      return Promise.reject(toError(error));
    }
    const id = message.id;
    return new Promise<unknown[]>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(id);
        reject(toError(signal.reason));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (answer) => {
          signal.removeEventListener("abort", onAbort);
          resolve([answer]);
        },
        reject: (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(toError(error));
        },
      });
      this.write(child, message);
    });
  }

  notify(message: Record<string, unknown>): Promise<void> {
    if (this.state === "running" && this.child) this.write(this.child, message);
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (this.state === "closed") return Promise.resolve();
    const child = this.child;
    this.state = "closed";
    this.failPending(new McpError("mcp-unreachable", "The server process was stopped."));
    if (child) this.stop(child);
    return Promise.resolve();
  }

  private start(): McpChildProcess {
    if (this.state === "running" && this.child) return this.child;
    if (this.state === "closed") {
      throw new McpError("mcp-unreachable", "The server process was stopped.");
    }
    if (this.state === "exited") {
      throw new McpError("mcp-unreachable", "The server process ended.", { sessionExpired: true });
    }
    const gate = this.options.restart;
    if (gate && this.now() < gate.blockedUntil) {
      throw this.redact(
        new McpError(
          "mcp-unreachable",
          `The process "${this.label}" stopped recently and is restarted after a pause.`,
        ),
      );
    }
    const { command, args, cwd } = this.options.transport;
    let child: McpChildProcess;
    try {
      child = this.options.launcher.spawn(command, args, {
        env: mcpEffectiveEnv(this.options.transport),
        ...(cwd ? { cwd } : {}),
      });
    } catch (error) {
      this.state = "exited";
      this.block();
      const code = errorCode(error);
      throw this.redact(
        new McpError(
          "mcp-unreachable",
          `The command "${this.label}" could not be started${code ? ` (${code})` : ""}. ${PATH_HINT}`,
        ),
      );
    }
    this.child = child;
    this.state = "running";
    child.onStdoutLine((line) => this.guarded(() => this.receive(line)));
    child.onStderr((chunk) => this.guarded(() => this.stderr.append(chunk)));
    child.onExit((code) => this.guarded(() => this.exited(child, code)));
    return child;
  }

  private write(child: McpChildProcess, message: Record<string, unknown>): void {
    try {
      child.write(JSON.stringify(message));
    } catch {
      this.abandon(new McpError("mcp-unreachable", `The process "${this.label}" stopped reading.`));
    }
  }

  private receive(line: string): void {
    if (this.state !== "running") return;
    if (line.length * 3 > MCP_RESPONSE_BYTES && byteLength(line) > MCP_RESPONSE_BYTES) {
      this.abandon(new McpError("mcp-invalid-response", "The response is too large."));
      return;
    }
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.abandon(
        new McpError("mcp-invalid-response", "The server wrote a line that is not JSON."),
      );
      return;
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isRecord(message) || "method" in message) continue;
      if (!("result" in message) && !("error" in message)) continue;
      const waiting = this.pending.get(message.id);
      if (!waiting) continue;
      this.pending.delete(message.id);
      waiting.resolve(message);
    }
  }

  private exited(child: McpChildProcess, code: number | null): void {
    this.stopTimer?.cancel();
    this.stopTimer = undefined;
    if (this.child === child) this.child = undefined;
    if (this.state === "running") {
      this.state = "exited";
      this.block();
      const last = this.stderr.lastLine();
      const status = code === null ? "" : ` with code ${code}`;
      this.failPending(
        new McpError(
          "mcp-unreachable",
          `The process "${this.label}" exited${status}.${last ? ` Last error output: ${last}` : ""} ${PATH_HINT}`,
        ),
      );
    }
    const text = this.stderr.text();
    if (text && this.options.log) {
      this.options.log.logResponse({
        url: this.label,
        method: "mcp stderr",
        status: code ?? 0,
        statusText: "exited",
        durationMs: 0,
        stderr: text,
      });
    }
  }

  private abandon(error: McpError): void {
    const child = this.child;
    if (this.state === "running") this.state = "exited";
    this.block();
    this.failPending(error);
    if (child) this.stop(child);
  }

  private stop(child: McpChildProcess): void {
    this.stopTimer?.cancel();
    quietly(() => child.kill(false));
    this.stopTimer = scheduleTimeout(() => {
      this.stopTimer = undefined;
      quietly(() => child.kill(true));
    }, MCP_STOP_TIMEOUT_MS);
  }

  private failPending(error: McpError): void {
    const redacted = this.redact(error);
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const request of waiting) request.reject(redacted);
  }

  private block(): void {
    if (this.options.restart) {
      this.options.restart.blockedUntil = this.now() + MCP_RESTART_BACKOFF_MS;
    }
  }

  private guarded(run: () => void): void {
    try {
      run();
    } catch {
      this.abandon(new McpError("mcp-invalid-response"));
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private redact(error: McpError): McpError {
    return redactMcpError(error, this.options.secrets);
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function errorCode(error: unknown): string | undefined {
  const code = isRecord(error) ? error.code : undefined;
  return typeof code === "string" && /^E[A-Z0-9]{1,15}$/.test(code) ? code : undefined;
}

function quietly(run: () => void): void {
  try {
    run();
  } catch {
    return;
  }
}
