import { buildBoundedRevisionSearchText } from "@core/chat/sourceRegistry";
import type {
  ConversationEvidenceRevision,
  ConversationSource,
  ConversationSourceRegistry,
} from "@core/chat/sourceRegistry";

export const MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION = 4_096;
const MAX_TOPICS = 8;
const MAX_SEARCH_TITLE_CHARACTERS = 512;
const MAX_SEARCH_CANONICAL_KEY_CHARACTERS = 1_024;
const MAX_SEARCH_REVISION_ID_CHARACTERS = 256;
export interface ChatSourceSearchProjection {
  source: ConversationSource;
  revision: ConversationEvidenceRevision;
  topics: string;
  searchText: string;
}

export function buildChatSourceSearchProjection(
  registry: ConversationSourceRegistry,
): ChatSourceSearchProjection[] {
  return registry.sources.flatMap((source) =>
    source.revisions.map((revision) => projectChatSourceRevision(source, revision)),
  );
}

export function projectChatSourceRevision(
  source: ConversationSource,
  revision: ConversationEvidenceRevision,
): ChatSourceSearchProjection {
  const metadata = buildBoundedSearchText(
    [
      source.title.slice(0, MAX_SEARCH_TITLE_CHARACTERS),
      source.identity.canonicalKey.slice(0, MAX_SEARCH_CANONICAL_KEY_CHARACTERS),
      revision.id.slice(0, MAX_SEARCH_REVISION_ID_CHARACTERS),
    ],
    MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
  );
  const evidenceBudget = Math.max(
    0,
    MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION - metadata.length - (metadata ? 1 : 0),
  );
  const boundedEvidence = buildBoundedRevisionSearchText(revision, evidenceBudget);
  const topics = topicsFromBoundedText(boundedEvidence);
  const searchText = buildBoundedSearchText(
    [metadata, boundedEvidence],
    MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
  )
    .toLowerCase()
    .slice(0, MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION);
  return { source, revision, topics, searchText };
}

export function buildBoundedSearchText(parts: Iterable<string>, maximumCharacters: number): string {
  let remaining = Math.max(0, maximumCharacters);
  const bounded: string[] = [];
  const iterator = parts[Symbol.iterator]();
  while (remaining > 0) {
    const next = iterator.next();
    if (next.done) break;
    if (bounded.length > 0) {
      bounded.push(" ");
      remaining -= 1;
      if (remaining === 0) break;
    }
    const part = next.value.slice(0, remaining);
    bounded.push(part);
    remaining -= part.length;
  }
  return bounded.join("");
}

function topicsFromBoundedText(text: string): string {
  const topics = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}]{3,}/gu)) {
    topics.add(match[0]);
    if (topics.size === MAX_TOPICS) break;
  }
  return [...topics].join(", ");
}
