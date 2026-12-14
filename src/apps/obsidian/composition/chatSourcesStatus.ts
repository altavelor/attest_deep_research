import { getActiveIndexProfile } from "@adapters/settings";
import type { ChatSourcesStatus } from "@apps/obsidian/ui/chat/sources/chatSourcesStatus";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { decideWebIndexStatus } from "@core/chat/webIndexStatus";
import type { CompositionContext } from "./CompositionContext";
import { webIndexStatusInputs } from "./pageAccess";
import { resolveIndexProfileForUse } from "./profileResolvers";

/** Says how the next run of a chat would use the web index and the vault index, without any request. */
export function chatSourcesStatus(
  ctx: CompositionContext,
  chat: SavedChatSettings,
): ChatSourcesStatus {
  return {
    web: decideWebIndexStatus(webIndexStatusInputs(ctx, chat)),
    vault: {
      searched: chat.searchMode !== "webOnly" && chat.searchMode !== "none",
      indexName: indexName(ctx, chat.indexProfileId),
    },
  };
}

function indexName(ctx: CompositionContext, profileId?: string): string {
  const settings = ctx.getSettings();
  try {
    return resolveIndexProfileForUse(settings, ctx.translator.t, profileId).name;
  } catch {
    const chosen = settings.indexProfiles.find(({ id }) => id === profileId);
    return (chosen ?? getActiveIndexProfile(settings)).name;
  }
}
