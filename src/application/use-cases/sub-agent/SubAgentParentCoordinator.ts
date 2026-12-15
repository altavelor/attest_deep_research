import type {
  SubAgentDeliveredResult,
  SubAgentDelegator,
  SubAgentHost,
  SubAgentParentCoordinatorPort,
} from "@application/ports/subAgent";
import type { SubAgentRunRef } from "@core/research";
import { scheduleTimeout, toError } from "@shared";

export interface SubAgentParentCoordinatorDeps {
  delegator: Pick<SubAgentDelegator, "getResult">;
  host: Pick<SubAgentHost, "subscribeResults" | "listRunRefs" | "closeAll">;
  parentRunId: string;
  pendingBatches?(): number;
  maxFinalizeWaitMs?: number;
  logError?(error: unknown): void;
}

/**
 * Delivers the terminal results of one parent run's children at model round boundaries and keeps
 * the parent from publishing a final answer while children are pending, waiting on result signals
 * only. While a child runs or its import is written the wait is unbounded; otherwise queued runs,
 * unreadable results and unfinished map_sources batches are waited on within one bound, after
 * which every child is closed as finalize-timeout.
 */
export class SubAgentParentCoordinator implements SubAgentParentCoordinatorPort {
  static readonly maxFinalizeWaitMs = 600_000;

  private readonly acknowledged = new Map<string, number>();
  private deadline: { expired: boolean; reached: Promise<void>; cancel(): void } | null = null;
  private disposed = false;
  private release = (): void => undefined;
  private readonly released = new Promise<void>((resolve) => (this.release = resolve));

  constructor(private readonly deps: SubAgentParentCoordinatorDeps) {}

  async beforeModelRound(): Promise<readonly SubAgentDeliveredResult[]> {
    return (await this.scan()).undelivered;
  }

  acknowledgeResults(results: readonly { ref: SubAgentRunRef; resultRevision: number }[]): void {
    for (const { ref, resultRevision } of results) {
      const key = refKey(ref);
      this.acknowledged.set(key, Math.max(this.acknowledged.get(key) ?? -1, resultRevision));
    }
  }

  async beforeFinalize(signal?: AbortSignal): Promise<"ready" | "resume-with-results"> {
    for (;;) {
      let wake = (): void => undefined;
      const changed = new Promise<void>((resolve) => (wake = resolve));
      const unsubscribe = this.deps.host.subscribeResults(() => wake());
      try {
        if (this.disposed) return "ready";
        const { undelivered, pending, running } = await this.scan();
        if (undelivered.length > 0) return "resume-with-results";
        if (pending === 0) return "ready";
        const deadline = running ? this.clearDeadline() : this.startDeadline();
        if (deadline?.expired) {
          await this.deps.host
            .closeAll(this.deps.parentRunId, "finalize-timeout")
            .catch((error: unknown) => this.deps.logError?.(error));
          return "ready";
        }
        await waitFor([changed, this.released, ...(deadline ? [deadline.reached] : [])], signal);
      } finally {
        unsubscribe();
      }
    }
  }

  /** Cancels the finalize deadline and releases a waiting finalize, which then reports ready. */
  dispose(): void {
    this.disposed = true;
    this.deadline?.cancel();
    this.release();
  }

  private async scan(): Promise<{
    undelivered: SubAgentDeliveredResult[];
    pending: number;
    running: boolean;
  }> {
    const refs = this.deps.host.listRunRefs(this.deps.parentRunId);
    const undelivered: SubAgentDeliveredResult[] = [];
    let pending = this.deps.pendingBatches?.() ?? 0;
    let running = false;
    for (const ref of refs) {
      const result = await this.deps.delegator
        .getResult(ref.sessionId, ref.runId)
        .catch(() => null);
      if (!result || result.state === "pending") {
        pending += 1;
        running ||= result?.run.status === "running" || result?.run.status === "completed";
      } else if ((this.acknowledged.get(refKey(ref)) ?? -1) < result.resultRevision) {
        undelivered.push({ ref, result });
      }
    }
    return { undelivered, pending, running };
  }

  private clearDeadline(): null {
    this.deadline?.cancel();
    this.deadline = null;
    return null;
  }

  private startDeadline(): NonNullable<SubAgentParentCoordinator["deadline"]> {
    if (this.deadline) return this.deadline;
    let reach = (): void => undefined;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const state = { expired: false, reached, cancel: () => timer.cancel() };
    const timer = scheduleTimeout(() => {
      state.expired = true;
      reach();
    }, this.deps.maxFinalizeWaitMs ?? SubAgentParentCoordinator.maxFinalizeWaitMs);
    this.deadline = state;
    return state;
  }
}

function refKey(ref: SubAgentRunRef): string {
  return `${ref.sessionId}\u0000${ref.runId}`;
}

function waitFor(events: readonly Promise<void>[], signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal!));
    signal?.addEventListener("abort", onAbort, { once: true });
    void Promise.race(events).then(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

function abortError(signal: AbortSignal): Error {
  return toError(signal.reason ?? new DOMException("Cancelled", "AbortError"));
}
