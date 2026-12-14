import type { ChatWebEmbedding } from "@adapters/chat-web";
import type { ResearchSearchMode } from "@core/research";
import { scheduleTimeout } from "@shared";
import type { CompositionContext } from "./CompositionContext";
import { resolveChatWebEmbedding } from "./indexingFactory";

export type PageAccess = "indexed" | "direct";

export const EMBEDDING_PROBE_TIMEOUT_MS = 5_000;

/** Probes only for a chat turn that can search the web; with the web index off no turn touches it. */
export async function pageAccessForTurn(
  ctx: CompositionContext,
  searchMode: ResearchSearchMode | undefined,
  chatId: string | null | undefined,
  stop?: AbortSignal,
): Promise<PageAccess> {
  if (chatId && !ctx.getSettings().webIndex.enabled) return "direct";
  const readsWeb = searchMode === "webOnly" || searchMode === "indexAndWeb";
  return chatId && readsWeb ? resolvePageAccess(ctx, stop) : "indexed";
}

/**
 * Chooses how a run reads web pages: through the chat index only when an embedding model is set up
 * and answers a short request in time, directly otherwise.
 */
export async function resolvePageAccess(
  ctx: CompositionContext,
  stop?: AbortSignal,
): Promise<PageAccess> {
  let embedding: ChatWebEmbedding | null;
  try {
    embedding = resolveChatWebEmbedding(ctx);
  } catch {
    return "direct";
  }
  return embedding && (await answersProbe(embedding, stop)) ? "indexed" : "direct";
}

async function answersProbe(
  { client, model }: ChatWebEmbedding,
  stop?: AbortSignal,
): Promise<boolean> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const stopped = new Promise<undefined>((resolve) => {
    controller.signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  if (stop?.aborted) abort();
  else stop?.addEventListener("abort", abort, { once: true });
  const timer = scheduleTimeout(abort, EMBEDDING_PROBE_TIMEOUT_MS);
  try {
    const answer = await Promise.race([
      client.embed({ model, input: ["ping"], signal: controller.signal }),
      stopped,
    ]);
    return Boolean(answer?.embeddings[0]?.length);
  } catch {
    return false;
  } finally {
    timer.cancel();
    stop?.removeEventListener("abort", abort);
  }
}
