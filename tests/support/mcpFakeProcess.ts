import { vi } from "vitest";

import { confirmMcpLaunch } from "@adapters/mcp";
import type { McpChildProcess, McpLaunchTrustPort, McpProcessLauncher } from "@application/ports";
import { MCP_PROTOCOL_VERSION, type McpServerProfile } from "@core/mcp";

export interface FakeMcpSpawn {
  command: string;
  args: readonly string[];
  options: { env: Record<string, string>; cwd?: string };
  process: FakeMcpChildProcess;
}

export interface FakeMcpProcessScript {
  results?: Record<string, (params: Record<string, unknown> | undefined) => unknown>;
  answer?: boolean;
  silent?: string[];
}

/**
 * A scripted local MCP server process. It records written lines and kill signals, answers
 * `initialize` and list requests on a microtask except silenced methods, and lets a
 * test write stdout lines, stderr text or an exit by hand.
 */
class FakeMcpChildProcess implements McpChildProcess {
  readonly written: Record<string, unknown>[] = [];
  readonly kills: boolean[] = [];
  private readonly lines: ((line: string) => void)[] = [];
  private readonly errors: ((chunk: string) => void)[] = [];
  private readonly exits: ((code: number | null) => void)[] = [];

  constructor(private readonly script: FakeMcpProcessScript) {}

  write(line: string): void {
    const message = JSON.parse(line) as { id?: unknown; method?: string; params?: never };
    this.written.push(message);
    if (this.script.answer === false || message.id === undefined) return;
    if (this.script.silent?.includes(message.method ?? "")) return;
    const results = {
      initialize: () => ({
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "fake" },
      }),
      "tools/list": () => ({ tools: [] }),
      ...this.script.results,
    } as Record<string, (params: Record<string, unknown> | undefined) => unknown>;
    const result = results[message.method ?? ""]?.(message.params);
    queueMicrotask(() =>
      this.stdout(
        JSON.stringify(
          result === undefined
            ? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "nope" } }
            : { jsonrpc: "2.0", id: message.id, result },
        ),
      ),
    );
  }

  onStdoutLine(listener: (line: string) => void): void {
    this.lines.push(listener);
  }

  onStderr(listener: (chunk: string) => void): void {
    this.errors.push(listener);
  }

  onExit(listener: (code: number | null) => void): void {
    this.exits.push(listener);
  }

  kill(force: boolean): void {
    this.kills.push(force);
  }

  stdout(line: string): void {
    for (const listener of this.lines) listener(line);
  }

  stderr(chunk: string): void {
    for (const listener of this.errors) listener(chunk);
  }

  exit(code: number | null): void {
    for (const listener of this.exits) listener(code);
  }

  requests(method: string): Record<string, unknown>[] {
    return this.written.filter((message) => message.method === method);
  }
}

/** Builds a fake process launcher that records every spawn; no real process is started. */
export function createFakeMcpProcessLauncher(script: FakeMcpProcessScript = {}): {
  launcher: McpProcessLauncher;
  spawns: FakeMcpSpawn[];
} {
  const spawns: FakeMcpSpawn[] = [];
  const launcher: McpProcessLauncher = {
    spawn: (command, args, options) => {
      const process = new FakeMcpChildProcess(script);
      spawns.push({ command, args, options, process });
      return process;
    },
  };
  return { launcher, spawns };
}

type NodeListener = (value: unknown) => void;

/** Builds a stand-in for a Node child process: `fire("stdout:data", chunk)` emits a stream event and `fire("exit", 0)` a process event. */
export function createFakeNodeChild(pid: number | undefined) {
  const handlers = new Map<string, NodeListener[]>();
  const on = (prefix: string) => (event: string, listener: NodeListener) => {
    handlers.set(`${prefix}${event}`, [...(handlers.get(`${prefix}${event}`) ?? []), listener]);
  };
  const fire = (key: string, value: unknown) => {
    for (const listener of handlers.get(key) ?? []) listener(value);
  };
  const written: string[] = [];
  return {
    fire,
    written,
    child: {
      pid,
      stdin: { on: on("stdin:"), write: (chunk: string) => written.push(chunk) },
      stdout: { on: on("stdout:") },
      stderr: { on: on("stderr:") },
      on: on(""),
      kill: vi.fn(),
    },
  };
}

/** Builds an in-memory device launch trust in which the given profiles' exact launches are confirmed. */
export function createFakeMcpLaunchTrust(...confirmed: McpServerProfile[]): McpLaunchTrustPort & {
  records: Map<string, string>;
} {
  const records = new Map<string, string>();
  const trust = {
    records,
    isConfirmed: (profileId: string, digest: string) => records.get(profileId) === digest,
    confirm: (profileId: string, digest: string) => void records.set(profileId, digest),
    forget: (profileId: string) => void records.delete(profileId),
  };
  for (const profile of confirmed) confirmMcpLaunch(trust, profile);
  return trust;
}
