import { Platform } from "obsidian";

import { McpLineFramer } from "@adapters/mcp";
import type { McpChildProcess, McpProcessLauncher } from "@application/ports";
import { MCP_RESPONSE_BYTES } from "@core/mcp";
import { scheduleTimeout, type ScheduledTimeout } from "@shared";

export const MCP_EXIT_CLOSE_GRACE_MS = 250;

declare global {
  interface Window {
    require?: (id: string) => unknown;
  }
}

interface NodeStream {
  on(event: "data" | "error", listener: (value: never) => void): unknown;
}

interface NodeStdin extends NodeStream {
  write(chunk: string): boolean;
}

interface NodeChild {
  pid?: number;
  stdin: NodeStdin | null;
  stdout: NodeStream | null;
  stderr: NodeStream | null;
  on(event: "close" | "exit" | "error", listener: (value: never) => void): unknown;
  kill(signal: string): boolean;
}

interface NodeChildProcessApi {
  spawn(
    command: string,
    args: string[],
    options: {
      env: Record<string, string>;
      cwd?: string;
      shell: false;
      windowsHide: true;
      stdio: ["pipe", "pipe", "pipe"];
    },
  ): NodeChild;
}

interface HostProcess {
  process?: { env?: Record<string, string | undefined> };
}

/**
 * Returns a process launcher backed by Electron's `child_process`, or nothing on mobile and
 * wherever `window.require` is missing. The module is required only inside this call, so the
 * bundle still loads where Node is absent; commands start without a shell.
 */
export function loadDesktopProcessApi(): McpProcessLauncher | undefined {
  if (!Platform.isDesktopApp || typeof window === "undefined") return undefined;
  if (typeof window.require !== "function") return undefined;
  let api: NodeChildProcessApi | undefined;
  try {
    api = window.require("child_process") as NodeChildProcessApi | undefined;
  } catch {
    return undefined;
  }
  if (typeof api?.spawn !== "function") return undefined;
  const nodeApi = api;
  const inherited = definedEntries((window as unknown as HostProcess).process?.env);
  return {
    spawn: (command, args, options) =>
      wrapChild(
        nodeApi.spawn(command, [...args], {
          env: { ...inherited, ...options.env },
          ...(options.cwd ? { cwd: options.cwd } : {}),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        }),
      ),
  };
}

function definedEntries(
  env: Record<string, string | undefined> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value === "string") result[name] = value;
  }
  return result;
}

/**
 * Adapts a Node child process to the MCP port: stdout becomes bounded lines, stderr text, and
 * the exit is reported once after the streams closed or a short grace after the process exited,
 * including a launch failure the process emits as an error. No listener exception or write failure escapes.
 */
function wrapChild(child: NodeChild): McpChildProcess {
  const lineListeners: ((line: string) => void)[] = [];
  const stderrListeners: ((chunk: string) => void)[] = [];
  const exitListeners: ((code: number | null) => void)[] = [];
  let exited = false;
  let grace: ScheduledTimeout | undefined;
  const emit = <T>(listeners: ((value: T) => void)[], value: T) => {
    for (const listener of listeners) {
      try {
        listener(value);
      } catch {
        continue;
      }
    }
  };
  const finish = (code: number | null) => {
    if (exited) return;
    exited = true;
    grace?.cancel();
    framer.end();
    emit(exitListeners, code);
  };
  const framer = new McpLineFramer(MCP_RESPONSE_BYTES, (line) => emit(lineListeners, line));
  const stderrDecoder = new TextDecoder();
  child.stdout?.on("data", (chunk: Uint8Array) => framer.push(chunk));
  child.stderr?.on("data", (chunk: Uint8Array) =>
    emit(stderrListeners, stderrDecoder.decode(chunk, { stream: true })),
  );
  child.stdin?.on("error", () => undefined);
  child.stdout?.on("error", () => undefined);
  child.stderr?.on("error", () => undefined);
  child.on("error", (error: unknown) => {
    emit(stderrListeners, `${processFailure(error)}\n`);
    if (child.pid === undefined) finish(null);
  });
  child.on("exit", (code: number | null) => {
    grace ??= scheduleTimeout(() => finish(code), MCP_EXIT_CLOSE_GRACE_MS);
  });
  child.on("close", (code: number | null) => finish(code));
  return {
    write: (line) => {
      if (exited) return;
      try {
        child.stdin?.write(`${line}\n`);
      } catch {
        return;
      }
    },
    onStdoutLine: (listener) => lineListeners.push(listener),
    onStderr: (listener) => stderrListeners.push(listener),
    onExit: (listener) => exitListeners.push(listener),
    kill: (force) => {
      if (exited) return;
      try {
        child.kill(force ? "SIGKILL" : "SIGTERM");
      } catch {
        return;
      }
    },
  };
}

/** Describes a process error by its code alone, so neither the command path nor its arguments leak. */
function processFailure(error: unknown): string {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^E[A-Z0-9]{1,15}$/.test(code)
    ? `The process failed (${code}).`
    : "The process failed.";
}
