import type { ChatWebPages } from "@application/ports";
import { TASK_INDEX_TIMEOUT_MS } from "@core/web";
import { scheduleTimeout } from "@shared";

/**
 * Embeds a stored page within the index deadline and reports whether the index now holds the
 * version just read, so the page can be read through it.
 */
export async function indexPage(
  webPages: ChatWebPages,
  evidenceId: string,
  scope: { url: string; finalUrl: string; hosts?: readonly string[] },
  version: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const waiting = new AbortController();
  const stop = (): void => waiting.abort();
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  const timer = scheduleTimeout(stop, TASK_INDEX_TIMEOUT_MS);
  const stopped = new Promise<void>((resolve) => {
    if (waiting.signal.aborted) resolve();
    else waiting.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  try {
    if ((await webPages.get(evidenceId))?.version !== version) return false;
    await Promise.race([webPages.embed(evidenceId, waiting.signal, scope), stopped]);
    const stored = await webPages.get(evidenceId);
    return stored?.state === "indexed" && stored.version === version;
  } catch {
    return false;
  } finally {
    timer.cancel();
    signal?.removeEventListener("abort", stop);
  }
}
