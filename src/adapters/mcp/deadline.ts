import { McpError } from "@core/mcp";
import { scheduleTimeout, toError } from "@shared";

/**
 * Runs work under its own abort signal that follows the caller's signal and
 * aborts with an `mcp-timeout` error once the deadline passes. The timer and
 * the caller listener are released when the work settles.
 */
export async function withMcpDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const follow = () => controller.abort(signal?.reason);
  if (signal?.aborted) follow();
  signal?.addEventListener("abort", follow, { once: true });
  const timer = scheduleTimeout(() => controller.abort(new McpError("mcp-timeout")), timeoutMs);
  try {
    return await abortable(work(controller.signal), controller.signal);
  } finally {
    timer.cancel();
    signal?.removeEventListener("abort", follow);
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(toError(signal.reason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toError(signal.reason));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
