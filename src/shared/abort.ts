/** Links work to either of two cancellation signals. */
export function linkAbortSignals(parent: AbortSignal, caller?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (parent.aborted || caller?.aborted) {
    abort();
  } else {
    parent.addEventListener("abort", abort, { once: true });
    caller?.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    abort,
    dispose: () => {
      caller?.removeEventListener("abort", abort);
      parent.removeEventListener("abort", abort);
    },
  };
}
