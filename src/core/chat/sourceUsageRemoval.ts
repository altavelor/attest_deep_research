import type { ConversationSourceRegistry } from "./sourceRegistry";

export function withoutMessageUsages(
  registry: ConversationSourceRegistry,
  messageIds: ReadonlySet<string>,
): ConversationSourceRegistry {
  return {
    sources: registry.sources.map((source) => ({
      ...source,
      revisions: source.revisions.map((revision) => ({
        ...revision,
        usages: revision.usages.filter((usage) => !messageIds.has(usage.messageId)),
      })),
    })),
  };
}
