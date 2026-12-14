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

export type ChatSourceStorageTag = "web-index" | "vault-index" | "direct";
export type ChatSourceUseTag = "cited" | "read" | "loaded" | "found" | "failed";

export interface ChatSourceTags {
  storage: ChatSourceStorageTag[];
  use: ChatSourceUseTag;
  indexState?: "processing" | "words-only";
}

export const WEB_SOURCE_FILTERS = ["all", "in-index", "direct", "found", "cited"] as const;
export const VAULT_SOURCE_FILTERS = ["all", "from-index", "direct", "cited"] as const;
export type ChatSourceFilter =
  (typeof WEB_SOURCE_FILTERS)[number] | (typeof VAULT_SOURCE_FILTERS)[number];

const USE_ORDER: Record<ChatSourceUseTag, number> = {
  cited: 0,
  read: 1,
  loaded: 2,
  found: 3,
  failed: 4,
};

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
  return !chatSourceWasFetched(source);
}

export function chatSourceWasFetched(source?: ConversationSource): boolean {
  return (
    source?.revisions.some((revision) =>
      revision.chunks.some(({ source }) => source.kind === "web" && source.wasContentFetched),
    ) === true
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

/**
 * Says where a source of a chat is kept and what the model did with it. A web source takes its
 * stored page and whether that page still waits for its embedding; a vault source takes neither.
 */
export function chatSourceTags(
  page?: ChatWebPageRecord,
  source?: ConversationSource,
  processing = false,
): ChatSourceTags {
  const stored = page && page.state !== "failed" ? page : undefined;
  const storage: ChatSourceStorageTag[] = [];
  if (stored) storage.push("web-index");
  if (source?.readFromVaultIndex) storage.push("vault-index");
  if (source?.readDirectly) storage.push("direct");
  return {
    storage,
    use: useOf(page, source),
    ...(stored?.state === "words-only"
      ? { indexState: processing ? "processing" : "words-only" }
      : {}),
  };
}

function useOf(page?: ChatWebPageRecord, source?: ConversationSource): ChatSourceUseTag {
  if (page?.cited || chatSourceHasUsage(source)) return "cited";
  if (source && source.identity.kind !== "web") return "read";
  if (page?.status === "read" || chatSourceWasFetched(source)) return "read";
  if (!page) return "found";
  return page.state === "failed" ? "failed" : "loaded";
}

/** Tells whether a source with these tags is listed under a filter of either tab. */
export function matchesSourceFilter(tags: ChatSourceTags, filter: ChatSourceFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "in-index":
      return tags.storage.includes("web-index");
    case "from-index":
      return tags.storage.includes("vault-index");
    case "direct":
      return tags.storage.includes("direct");
    case "found":
    case "cited":
      return tags.use === filter;
  }
}

/** Orders sources by use, and sources of one use by whether an index holds them. */
export function compareBySourceUse(left: ChatSourceTags, right: ChatSourceTags): number {
  return (
    USE_ORDER[left.use] - USE_ORDER[right.use] || Number(indexed(right)) - Number(indexed(left))
  );
}

function indexed({ storage }: ChatSourceTags): boolean {
  return storage.includes("web-index") || storage.includes("vault-index");
}
