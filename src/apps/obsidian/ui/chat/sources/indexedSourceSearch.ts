import type { ChatWebHit } from "@application/ports";
import { chatSourceCitationCount, type ChatSourceRow } from "@core/chat/chatSourceRows";

export const SOURCE_FILTERS = ["all", "cited", "read", "found"] as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[number];
export const MAX_PASSAGES = 30;
const MAX_PASSAGES_PER_PAGE = 3;

export function selectSourceRows(
  rows: readonly ChatSourceRow[],
  filter: SourceFilter,
  query: string,
  highlights: ReadonlyMap<string, ChatWebHit[]>,
): { counts: Record<SourceFilter, number>; rows: ChatSourceRow[] } {
  const candidates = rows.filter(
    (row) =>
      !query || metadataMatches(row, query) || (row.page && highlights.has(row.page.evidenceId)),
  );
  const counts = { all: candidates.length, cited: 0, read: 0, found: 0 };
  for (const row of candidates) {
    if (matchesFilter(row, "cited")) counts.cited += 1;
    if (matchesFilter(row, "read")) counts.read += 1;
    if (matchesFilter(row, "found")) counts.found += 1;
  }
  return { counts, rows: candidates.filter((row) => matchesFilter(row, filter)) };
}

function matchesFilter(row: ChatSourceRow, filter: SourceFilter): boolean {
  if (filter === "all") return true;
  if (row.kind !== "web") return false;
  return filter === "cited"
    ? row.state === "cited" || Boolean(row.page?.cited || chatSourceCitationCount(row.source))
    : row.state === filter;
}

function metadataMatches(row: ChatSourceRow, query: string): boolean {
  return [
    row.title,
    row.address,
    row.page?.title,
    row.page?.finalUrl,
    row.source?.identity.canonicalKey,
  ].some((value) => value?.toLowerCase().includes(query));
}

export function groupPassages(hits: readonly ChatWebHit[]): Map<string, ChatWebHit[]> {
  const grouped = new Map<string, ChatWebHit[]>();
  for (const hit of hits.slice(0, MAX_PASSAGES)) {
    const page = grouped.get(hit.evidenceId) ?? [];
    if (page.length >= MAX_PASSAGES_PER_PAGE) continue;
    page.push(hit);
    grouped.set(hit.evidenceId, page);
  }
  return grouped;
}
