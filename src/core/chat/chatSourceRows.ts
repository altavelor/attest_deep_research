import type { ChatWebPageRecord } from "./chatWebPage";
import {
  canonicalSourceKey,
  type ConversationSource,
  type ConversationSourceRegistry,
} from "./sourceRegistry";

export interface ChatSourceRow {
  key: string;
  title: string;
  address: string;
  kind: ConversationSource["identity"]["kind"];
  state: "cited" | "read" | "found" | "failed" | "not-indexed";
  page?: ChatWebPageRecord;
  source?: ConversationSource;
}

const stateOrder = { cited: 0, read: 1, found: 2, failed: 3, "not-indexed": 4 };
export const CHAT_SOURCE_COLUMNS = [
  "title",
  "site",
  "state",
  "size",
  "fetched",
  "citations",
] as const;
export type ChatSourceColumn = (typeof CHAT_SOURCE_COLUMNS)[number];
export type ChatSourceSortDirection = "ascending" | "descending";

export function joinChatSources(
  registry: ConversationSourceRegistry,
  pages: readonly ChatWebPageRecord[],
): ChatSourceRow[] {
  const byUrl = new Map<string, ChatWebPageRecord>();
  for (const page of pages) {
    const key = chatSourceWebKey(page.url);
    const previous = byUrl.get(key);
    if (!previous || page.fetchedAt > previous.fetchedAt) byUrl.set(key, page);
  }

  const matched = new Set<string>();
  const rows = registry.sources.map((source): ChatSourceRow => {
    const { kind, canonicalKey } = source.identity;
    const firstSource = source.revisions[0]?.chunks[0]?.source;
    const page = kind === "web" ? byUrl.get(chatSourceWebKey(canonicalKey)) : undefined;
    if (page) matched.add(page.evidenceId);
    return {
      key: `source:${source.id}`,
      title: source.title || page?.title || canonicalKey,
      address: page?.url ?? (firstSource?.kind === "web" ? firstSource.url : canonicalKey),
      kind,
      state: rowState(page, source),
      source,
      ...(page ? { page } : {}),
    };
  });
  for (const page of pages) {
    if (matched.has(page.evidenceId)) continue;
    rows.push({
      key: `page:${page.evidenceId}`,
      title: page.title || page.url,
      address: page.url,
      kind: "web",
      state: rowState(page),
      page,
    });
  }
  return rows;
}

export function chatSourceWebKey(url: string): string {
  return canonicalSourceKey({
    kind: "web",
    id: "",
    url,
    title: "",
    snippet: "",
    retrievedAt: "",
    wasContentFetched: false,
  });
}

function rowState(page?: ChatWebPageRecord, source?: ConversationSource): ChatSourceRow["state"] {
  if (!page) return isOnlyFound(source) ? "found" : "not-indexed";
  if (page.state === "failed") return "failed";
  if (page.cited || chatSourceHasUsage(source)) return "cited";
  return page.status;
}

/** Tells a web source a search returned from one the chat has read or cited. */
function isOnlyFound(source?: ConversationSource): boolean {
  if (source?.identity.kind !== "web" || chatSourceHasUsage(source)) return false;
  return !source.revisions.some((revision) =>
    revision.chunks.some(({ source }) => source.kind === "web" && source.wasContentFetched),
  );
}

export function chatSourceHasUsage(source?: ConversationSource): boolean {
  return source?.revisions.some((revision) => revision.usages.length > 0) === true;
}

export function chatSourceCitationCount(source?: ConversationSource): number {
  return (
    source?.revisions.reduce(
      (total, revision) =>
        total + revision.usages.reduce((count, usage) => count + usage.citationOffsets.length, 0),
      0,
    ) ?? 0
  );
}

export function chatSourceSite(row: ChatSourceRow): string {
  if (row.kind !== "web") return "";
  try {
    return new URL(row.address).hostname;
  } catch {
    return "";
  }
}

const sortValues = {
  title: (row) => row.title || undefined,
  site: (row) => chatSourceSite(row) || undefined,
  state: (row) => (row.kind === "web" ? stateOrder[row.state] : undefined),
  size: (row) => row.page?.chars,
  fetched: (row) => row.page?.fetchedAt || undefined,
  citations: (row) => chatSourceCitationCount(row.source),
} satisfies Record<ChatSourceColumn, (row: ChatSourceRow) => string | number | undefined>;

export function sortChatSources(
  rows: readonly ChatSourceRow[],
  column: ChatSourceColumn,
  direction: ChatSourceSortDirection,
): ChatSourceRow[] {
  const sign = direction === "ascending" ? 1 : -1;
  const sorted = rows.map((row) => ({ row, value: sortValues[column](row) }));
  sorted.sort((left, right) => {
    const { value: a } = left;
    const { value: b } = right;
    if (a === undefined || b === undefined) {
      if (a !== b) return a === undefined ? 1 : -1;
    } else {
      const compared =
        typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
      if (compared) return compared * sign;
    }
    return (right.row.page?.fetchedAt ?? "").localeCompare(left.row.page?.fetchedAt ?? "");
  });
  return sorted.map(({ row }) => row);
}
