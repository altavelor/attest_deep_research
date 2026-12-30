import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import { webEvidenceId } from "./evidence";
import { validatePublicWebUrl } from "./WebUrlPolicy";

/** Resolves the stored page IDs for web citations, including citations used only by artifacts. */
export function citedChatWebEvidenceIds(registry: ConversationSourceRegistry): string[] {
  const ids = new Set<string>();
  for (const source of registry.sources) {
    if (source.identity.kind !== "web") continue;
    for (const revision of source.revisions) {
      if (!revision.usages.length) continue;
      for (const { source: chunkSource } of revision.chunks) {
        if (chunkSource.kind !== "web") continue;
        const safe = validatePublicWebUrl(chunkSource.url);
        if (safe.ok) ids.add(webEvidenceId(safe.url));
      }
    }
  }
  return [...ids];
}
