import { TASK_PASSAGE_CHARS } from "./pageLimits";

export interface PageExtract {
  offset: number;
  text: string;
}

/** Fits ranked hits as verbatim passages, counting overlapping text only once. */
export function fitTaskPassages(
  page: string,
  hits: readonly PageExtract[],
  serializedRoom: number,
): PageExtract[] {
  const fits = (passages: PageExtract[]) =>
    passages.reduce((size, passage) => size + passage.text.length, 0) <= TASK_PASSAGE_CHARS &&
    JSON.stringify(passages).length <= serializedRoom;
  let kept: PageExtract[] = [];
  for (const hit of hits) {
    if (
      !Number.isSafeInteger(hit.offset) ||
      hit.offset < 0 ||
      !hit.text ||
      !page.startsWith(hit.text, hit.offset)
    )
      continue;

    const merged = mergePassages(page, [...kept, hit]);
    if (fits(merged)) {
      kept = merged;
      continue;
    }
    if (kept.length > 0) break;

    const text = prefixWithinLimit(hit.text, TASK_PASSAGE_CHARS, (prefix) =>
      fits([{ offset: hit.offset, text: prefix }]),
    );
    return text ? [{ offset: hit.offset, text }] : [];
  }
  return kept;
}

/** Finds the longest prefix that fits without cutting a surrogate pair. */
export function prefixWithinLimit(
  text: string,
  maxChars: number,
  fits: (prefix: string) => boolean,
): string {
  const prefix = (length: number): string => {
    if ((text.codePointAt(length - 1) ?? 0) > 0xffff) length -= 1;
    return text.slice(0, length);
  };
  let low = 0;
  let high = Math.min(text.length, maxChars);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(prefix(middle))) low = middle;
    else high = middle - 1;
  }
  return prefix(low);
}

function mergePassages(page: string, passages: PageExtract[]): PageExtract[] {
  const byOffset = passages
    .map(({ offset, text }, rank) => ({ offset, text, rank }))
    .sort((a, b) => a.offset - b.offset);
  const merged: typeof byOffset = [];
  for (const passage of byOffset) {
    const last = merged.at(-1);
    if (!last || passage.offset > last.offset + last.text.length) {
      merged.push(passage);
      continue;
    }
    const end = Math.max(last.offset + last.text.length, passage.offset + passage.text.length);
    last.text = page.slice(last.offset, end);
    last.rank = Math.min(last.rank, passage.rank);
  }
  return merged.sort((a, b) => a.rank - b.rank).map(({ offset, text }) => ({ offset, text }));
}
