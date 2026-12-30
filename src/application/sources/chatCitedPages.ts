import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import { citedWebEvidenceId } from "./evidence";

/** Resolves the stored page IDs for web citations, including citations used only by artifacts. */
export function citedChatWebEvidenceIds(registry: ConversationSourceRegistry): string[] {
  const ids = new Set<string>();
  for (const source of registry.sources) {
    if (source.identity.kind !== "web") continue;
    for (const revision of source.revisions) {
      if (!revision.usages.length) continue;
      for (const { source: chunkSource } of revision.chunks) {
        if (chunkSource.kind !== "web") continue;
        const id = citedWebEvidenceId(chunkSource);
        if (id) ids.add(id);
      }
    }
  }
  return [...ids];
}
