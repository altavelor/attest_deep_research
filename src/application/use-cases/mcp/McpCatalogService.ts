import {
  MCP_CONNECT_CONCURRENCY,
  mcpCheckFailure,
  type McpCheckOutcome,
  type McpServerProfile,
} from "@core/mcp";
import type { McpClientPort } from "@application/ports";
import { toError } from "@shared";

export type { McpCheckOutcome } from "@core/mcp";

export interface McpCatalogServiceOptions {
  concurrency?: number;
  now?: () => Date;
  onCheckFailed?: (profile: McpServerProfile, outcome: McpCheckOutcome & { ok: false }) => void;
}

interface RunningCheck {
  controller: AbortController;
  promise: Promise<McpCheckOutcome>;
}

/**
 * Runs connection checks through the MCP client with bounded parallelism and
 * one check per profile. A failure becomes an outcome with a redacted error,
 * while a cancelled check rejects with its cancellation reason.
 */
export class McpCatalogService {
  private readonly running = new Map<string, RunningCheck>();
  private readonly waiting: Array<() => void> = [];
  private readonly listeners = new Set<() => void>();
  private active = 0;
  private disposed = false;
  private readonly concurrency: number;
  private readonly now: () => Date;

  constructor(
    private readonly client: Pick<McpClientPort, "inspect">,
    private readonly options: McpCatalogServiceOptions = {},
  ) {
    this.concurrency = options.concurrency ?? MCP_CONNECT_CONCURRENCY;
    this.now = options.now ?? (() => new Date());
  }

  check(profile: McpServerProfile, signal?: AbortSignal): Promise<McpCheckOutcome> {
    if (this.disposed) return Promise.reject(cancellation());
    const existing = this.running.get(profile.id);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const promise = this.run(profile, controller.signal).finally(() => {
      signal?.removeEventListener("abort", onAbort);
      this.running.delete(profile.id);
      this.notify();
    });
    this.running.set(profile.id, { controller, promise });
    this.notify();
    return promise;
  }

  isChecking(profileId: string): boolean {
    return this.running.has(profileId);
  }

  cancel(profileId: string): void {
    this.running.get(profileId)?.controller.abort(cancellation());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    for (const check of this.running.values()) check.controller.abort(cancellation());
  }

  private async run(profile: McpServerProfile, signal: AbortSignal): Promise<McpCheckOutcome> {
    await this.acquire(signal);
    try {
      const catalog = await untilAborted(this.client.inspect(profile, signal), signal);
      return { ok: true, catalog };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      const outcome = this.failure(profile, error);
      this.options.onCheckFailed?.(profile, outcome);
      return outcome;
    } finally {
      this.release();
    }
  }

  private failure(profile: McpServerProfile, error: unknown): McpCheckOutcome & { ok: false } {
    return mcpCheckFailure(profile, error, this.now().toISOString());
  }

  private acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(toError(signal.reason));
    if (this.active < this.concurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const index = this.waiting.indexOf(grant);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(toError(signal.reason));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(grant);
    });
  }

  private release(): void {
    this.active -= 1;
    this.waiting.shift()?.();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

function cancellation(): Error {
  const reason = new Error("The MCP check was cancelled.");
  reason.name = "AbortError";
  return reason;
}

/** Settles with the work, or rejects with the abort reason as soon as the signal aborts. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toError(signal.reason));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
