import { isAttachedFilePath } from "./attachedFile";
import { mcpSourceDisplay } from "@core/retrieval";
import { storedMcpOrigin, type ChatWebPageRecord } from "./chatWebPage";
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
  tags: ChatSourceTags;
  mcp?: { label: string; href?: string; serverName: string };
  page?: ChatWebPageRecord;
  source?: ConversationSource;
  modifiedAt?: number;
}

export const WEB_SOURCE_COLUMNS = [
  "title",
  "site",
  "tags",
  "size",
  "fetched",
  "citations",
] as const;
export const VAULT_SOURCE_COLUMNS = [
  "title",
  "folder",
  "tags",
  "fragments",
  "modified",
  "citations",
] as const;
export type ChatSourceColumn =
  (typeof WEB_SOURCE_COLUMNS)[number] | (typeof VAULT_SOURCE_COLUMNS)[number];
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

/** Lists a chat's sources and stored pages as rows, `processing` naming pages still being embedded. */
export function joinChatSources(
  registry: ConversationSourceRegistry,
  pages: readonly ChatWebPageRecord[],
  processing: ReadonlySet<string> = new Set(),
): ChatSourceRow[] {
  const byUrl = new Map<string, ChatWebPageRecord>();
  for (const page of pages) {
    const key = chatSourceWebKey(page.url);
    const previous = byUrl.get(key);
    if (!previous || page.fetchedAt > previous.fetchedAt) byUrl.set(key, page);
  }

  const tagsOf = (page?: ChatWebPageRecord, source?: ConversationSource) =>
    chatSourceTags(page, source, page !== undefined && processing.has(page.evidenceId));
  const matched = new Set<string>();
  const rows = registry.sources.map((source): ChatSourceRow => {
    const { kind, canonicalKey } = source.identity;
    const firstSource = source.revisions[0]?.chunks[0]?.source;
    const mcp = firstSource && mcpSourceDisplay(firstSource);
    const page = kind === "web" ? byUrl.get(chatSourceWebKey(canonicalKey)) : undefined;
    if (page) matched.add(page.evidenceId);
    return {
      key: `source:${source.id}`,
      title: mcp ? mcp.label : source.title || page?.title || canonicalKey,
      address: mcp
        ? (mcp.href ?? "")
        : (page?.url ?? (firstSource?.kind === "web" ? firstSource.url : canonicalKey)),
      kind,
      tags: tagsOf(page, source),
      source,
      ...(mcp ? { mcp } : {}),
      ...(page ? { page } : {}),
    };
  });
  for (const page of pages) {
    if (matched.has(page.evidenceId)) continue;
    const mcp = page.mcp && mcpPageDisplay(page, page.mcp);
    rows.push({
      key: `page:${page.evidenceId}`,
      title: mcp ? mcp.label : page.title || page.url,
      address: mcp ? (mcp.href ?? "") : page.url,
      kind: "web",
      tags: tagsOf(page),
      page,
      ...(mcp ? { mcp } : {}),
    });
  }
  return rows;
}

function mcpPageDisplay(page: ChatWebPageRecord, mcp: NonNullable<ChatWebPageRecord["mcp"]>) {
  return mcpSourceDisplay({
    kind: "web",
    id: page.evidenceId,
    url: page.url,
    title: page.title,
    snippet: "",
    retrievedAt: page.fetchedAt,
    wasContentFetched: true,
    mcp: storedMcpOrigin(mcp),
  });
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

export function chatSourceFolder(row: ChatSourceRow): string {
  if (row.kind === "web" || isAttachedFilePath(row.address)) return "";
  return row.address.split("/").slice(0, -1).join("/");
}

export function chatSourceFragmentCount(source?: ConversationSource): number {
  const chunks = source?.revisions.flatMap((revision) => revision.chunks) ?? [];
  return new Set(chunks.map(({ id }) => id)).size;
}

const sortValues = {
  title: (row) => row.title || undefined,
  site: (row) => chatSourceSite(row) || undefined,
  folder: (row) => chatSourceFolder(row) || undefined,
  size: (row) => row.page?.chars,
  fragments: (row) => chatSourceFragmentCount(row.source),
  fetched: (row) => row.page?.fetchedAt || undefined,
  modified: (row) => row.modifiedAt,
  citations: (row) => chatSourceCitationCount(row.source),
} satisfies Record<
  Exclude<ChatSourceColumn, "tags">,
  (row: ChatSourceRow) => string | number | undefined
>;

export function sortChatSources(
  rows: readonly ChatSourceRow[],
  column: ChatSourceColumn,
  direction: ChatSourceSortDirection,
): ChatSourceRow[] {
  const sign = direction === "ascending" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const order =
      column === "tags"
        ? compareBySourceUse(left.tags, right.tags) * sign
        : compareValues(sortValues[column](left), sortValues[column](right), sign);
    return order || (right.page?.fetchedAt ?? "").localeCompare(left.page?.fetchedAt ?? "");
  });
}

function compareValues(
  left: string | number | undefined,
  right: string | number | undefined,
  sign: number,
): number {
  if (left === undefined || right === undefined) {
    return Number(left === undefined) - Number(right === undefined);
  }
  const compared =
    typeof left === "number" && typeof right === "number"
      ? left - right
      : String(left).localeCompare(String(right));
  return compared * sign;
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
