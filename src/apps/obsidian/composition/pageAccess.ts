import type { ChatWebEmbedding } from "@adapters/chat-web";
import { resolveChatModelProfile, resolveToolCapabilities } from "@adapters/settings";
import type { ChatRunDepth } from "@application/use-cases/chat";
import type { SavedChatSettings } from "@core/chat/savedChat";
import type { WebIndexStatusInputs } from "@core/chat/webIndexStatus";
import type { ResearchExecutionStrategy } from "@core/diagnostics";
import {
  readsPagesThroughIndex,
  resolveResearchExecutionPolicy,
  type ResearchSearchMode,
} from "@core/research";
import { DEFAULT_RESEARCH_PRESET } from "@core/research/deepResearch";
import { scheduleTimeout } from "@shared";
import type { CompositionContext } from "./CompositionContext";
import { resolveChatWebEmbedding } from "./indexingFactory";

export type PageAccess = "indexed" | "direct";

export const EMBEDDING_PROBE_TIMEOUT_MS = 5_000;

export interface PageAccessTurn extends ChatRunDepth {
  chatModelProfileId?: string;
  searchMode?: ResearchSearchMode;
  chatId?: string | null;
  mcpSources?: { embed: boolean };
}

/**
 * Decides how a chat run reads pages: directly with the web index off or, without an MCP source,
 * at a depth that skips it. A run with an MCP source keeps its pages in the index whatever the
 * search mode and depth, and searches them by words when no embedding model answers, so it asks
 * none. Otherwise the embedding model is probed only for a run that can search the web.
 */
export async function pageAccessForTurn(
  ctx: CompositionContext,
  turn: PageAccessTurn,
  stop?: AbortSignal,
): Promise<PageAccess> {
  if (!turn.chatId) return "indexed";
  if (!ctx.getSettings().webIndex.enabled) return "direct";
  if (turn.mcpSources) return "indexed";
  if (!depthUsesIndex(ctx, turn)) return "direct";
  const readsWeb = turn.searchMode === "webOnly" || turn.searchMode === "indexAndWeb";
  return readsWeb ? resolvePageAccess(ctx, stop) : "indexed";
}

function depthUsesIndex(ctx: CompositionContext, turn: PageAccessTurn): boolean {
  return readsPagesThroughIndex(strategyOfTurn(ctx, turn), turn.thinkingLevel);
}

function strategyOfTurn(
  ctx: CompositionContext,
  turn: Pick<PageAccessTurn, "mode" | "chatModelProfileId">,
): ResearchExecutionStrategy {
  const profile = resolveChatModelProfile(ctx.getSettings(), turn.chatModelProfileId);
  const { capabilities } = resolveToolCapabilities(profile?.capabilities?.toolCalling);
  return resolveResearchExecutionPolicy({ mode: turn.mode, capabilities }).strategy;
}

/** Supplies what decides the web index status of a chat's next web run, without any request. */
export function webIndexStatusInputs(
  ctx: CompositionContext,
  chat: Pick<SavedChatSettings, "chatModelProfileId" | "researchMode" | "thinkingLevel">,
): WebIndexStatusInputs {
  const { chatModelProfileId, researchMode: mode = "instant" } = chat;
  const model = currentWebEmbedding(ctx)?.model;
  return {
    enabled: ctx.getSettings().webIndex.enabled,
    strategy: strategyOfTurn(ctx, { mode, chatModelProfileId }),
    thinkingLevel: chat.thinkingLevel ?? DEFAULT_RESEARCH_PRESET,
    ...(model ? { model } : {}),
  };
}

/** Reads the web index embedding as set up now; null when none is usable, a broken one included. */
export function currentWebEmbedding(ctx: CompositionContext): ChatWebEmbedding | null {
  try {
    return resolveChatWebEmbedding(ctx);
  } catch {
    return null;
  }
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
