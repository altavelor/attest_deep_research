import type { ResearchService } from "@application/use-cases/research";
import type { ChatSessionFactoryOptions } from "./chatSessionFactory";
import type { CompositionContext } from "./CompositionContext";
import { createResearchService } from "./factories";
import { pageAccessForTurn } from "./pageAccess";

/**
 * Composes the research service of one chat turn, reading pages the way its model, mode, depth and
 * MCP sources call for.
 */
export async function createChatTurnService(
  ctx: CompositionContext,
  ...[chatModelProfileId, indexProfileId, searchMode, chatId, stop, depth, options]: Parameters<
    ChatSessionFactoryOptions["createResearchService"]
  >
): Promise<ResearchService> {
  const access = await pageAccessForTurn(
    ctx,
    {
      ...depth,
      chatModelProfileId,
      searchMode,
      chatId,
      ...(options.mcpSources ? { mcpSources: options.mcpSources } : {}),
    },
    stop,
  );
  return createResearchService(
    ctx,
    chatModelProfileId,
    indexProfileId,
    searchMode,
    chatId,
    access,
    options,
  );
}
