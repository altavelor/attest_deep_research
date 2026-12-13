import type {
  ChatWebHit,
  ChatWebJobPage,
  ChatWebPages,
  ChatWebSearchOptions,
} from "@application/ports";
import { MAX_FIND_LIMIT, TASK_INDEX_TIMEOUT_MS } from "@core/web";
import { linkAbortSignals, scheduleTimeout } from "@shared";

export const TASK_DESCRIPTION =
  "What you need from the page or pages, in a short sentence. A long page also returns the passages closest to the task.";

type TaskPageScope = ChatWebJobPage & { version: string; hosts?: readonly string[] };

/** Bounds semantic lookup and falls back to word matching under the original cancellation signal. */
export async function searchTaskPage(
  pages: ChatWebPages,
  evidenceId: string,
  task: string,
  scope: TaskPageScope,
  signal?: AbortSignal,
): Promise<ChatWebHit[]> {
  const query = linkAbortSignals(pages.background, signal);
  if (query.signal.aborted) return [];
  const semantic = linkAbortSignals(query.signal);
  let cancel = () => {};
  const cancelled = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined);
  });
  query.signal.addEventListener("abort", cancel, { once: true });
  let expire = () => {};
  const expired = new Promise<undefined>((resolve) => {
    expire = () => {
      semantic.abort();
      resolve(undefined);
    };
  });
  const timer = scheduleTimeout(expire, TASK_INDEX_TIMEOUT_MS);
  const options: ChatWebSearchOptions = {
    evidenceIds: [evidenceId],
    limit: MAX_FIND_LIMIT,
    hosts: scope.hosts,
  };

  try {
    const hybrid = hybridTaskSearch(pages, evidenceId, task, scope, options, semantic.signal);
    const ranked = await Promise.race([hybrid, expired, cancelled]);
    timer.cancel();
    if (query.signal.aborted) return [];
    const result =
      ranked ??
      (await Promise.race([
        pages.search(task, { ...options, wordsOnly: true, signal: query.signal }),
        cancelled,
      ]));
    return result?.hits.filter((hit) => hit.evidenceId === evidenceId) ?? [];
  } catch {
    return [];
  } finally {
    timer.cancel();
    query.signal.removeEventListener("abort", cancel);
    semantic.dispose();
    query.dispose();
  }
}

async function hybridTaskSearch(
  pages: ChatWebPages,
  evidenceId: string,
  task: string,
  scope: TaskPageScope,
  options: ChatWebSearchOptions,
  signal: AbortSignal,
) {
  try {
    await pages.embed(evidenceId, signal, scope);
    if (signal.aborted) return;
    const stored = await pages.get(evidenceId);
    if (signal.aborted || stored?.state !== "indexed" || stored.version !== scope.version) return;
    return await pages.search(task, { ...options, signal });
  } catch {
    return undefined;
  }
}
