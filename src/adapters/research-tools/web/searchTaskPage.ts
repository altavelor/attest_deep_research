import type { ChatWebHit, ChatWebJobPage, ChatWebPages } from "@application/ports";
import { MAX_FIND_LIMIT, TASK_INDEX_TIMEOUT_MS } from "@core/web";
import { scheduleTimeout } from "@shared";

export const TASK_DESCRIPTION =
  "What you need from the page or pages, in a short sentence. A long page also returns the passages closest to the task.";

/** Waits briefly for page vectors, then uses the index's word or hybrid lookup. */
export async function searchTaskPage(
  pages: ChatWebPages,
  evidenceId: string,
  task: string,
  scope: ChatWebJobPage & { hosts?: readonly string[] },
  signal?: AbortSignal,
): Promise<ChatWebHit[]> {
  await waitForTaskEmbedding(pages, evidenceId, scope, signal);
  if (signal?.aborted) return [];
  try {
    const { hits } = await pages.search(task, {
      evidenceIds: [evidenceId],
      limit: MAX_FIND_LIMIT,
      hosts: scope.hosts,
      signal,
    });
    return hits.filter((hit) => hit.evidenceId === evidenceId);
  } catch {
    return [];
  }
}

async function waitForTaskEmbedding(
  pages: ChatWebPages,
  evidenceId: string,
  scope: ChatWebJobPage,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const controller = new AbortController();
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = () => {
      controller.abort();
      resolve();
    };
  });
  const timer = scheduleTimeout(stop, TASK_INDEX_TIMEOUT_MS);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const embedding = Promise.resolve()
      .then(() => pages.embed(evidenceId, controller.signal, scope))
      .catch(() => {});
    await Promise.race([embedding, stopped]);
  } finally {
    timer.cancel();
    signal?.removeEventListener("abort", stop);
  }
}
