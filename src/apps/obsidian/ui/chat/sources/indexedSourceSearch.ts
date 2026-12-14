import type { ChatWebHit } from "@application/ports";
import {
  matchesSourceFilter,
  type ChatSourceFilter,
  type ChatSourceRow,
} from "@core/chat/chatSourceRows";

export const MAX_PASSAGES = 30;
const MAX_PASSAGES_PER_PAGE = 3;

export function selectSourceRows(
  rows: readonly ChatSourceRow[],
  filters: readonly ChatSourceFilter[],
  filter: ChatSourceFilter,
  query: string,
  highlights: ReadonlyMap<string, ChatWebHit[]>,
): { counts: ReadonlyMap<ChatSourceFilter, number>; rows: ChatSourceRow[] } {
  const candidates = rows.filter(
    (row) =>
      !query || metadataMatches(row, query) || (row.page && highlights.has(row.page.evidenceId)),
  );
  const listed = (wanted: ChatSourceFilter) =>
    candidates.filter((row) => matchesSourceFilter(row.tags, wanted));
  return {
    counts: new Map(filters.map((wanted) => [wanted, listed(wanted).length])),
    rows: listed(filter),
  };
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
