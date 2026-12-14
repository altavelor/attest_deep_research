import {
  MAX_PAGE_EVIDENCE_CHARS,
  MIN_READ_RANGE_CHARS,
  trimToBoundary,
  type PageExtract,
  type PageExtractCandidate,
} from "@core/web";

const PASSAGE_SEPARATOR_CHARS = 40;

export interface PagePart {
  offset: number;
  text: string;
  seq: number;
}

export interface PageParts {
  generation: number;
  head: string;
  passages: PagePart[];
  seq: number;
  version?: string;
  storedAt?: string;
  origin?: "search-provider";
}

export type ImportedPage = Pick<PageParts, "head" | "passages">;

/** Splits composed page evidence back into its head and the passages marked with their offsets. */
export function splitPageEvidence(text: string): ImportedPage {
  const [head = "", ...marked] = text.split(/\n\n\[… offset (\d+) …\]\n/u);
  const passages: PagePart[] = [];
  for (let index = 0; index + 1 < marked.length; index += 2) {
    passages.push({ offset: Number(marked[index]), text: marked[index + 1]!, seq: 0 });
  }
  return { head, passages };
}

/** Reports whether a page still carries, at the same places, everything read from it. */
export function holdsImportedText(text: string, { head, passages }: ImportedPage): boolean {
  return text.startsWith(head) && passages.every((part) => text.startsWith(part.text, part.offset));
}

/**
 * Returns the passages that still fit the evidence of the page next to what it already holds, the
 * last one cut to the room left. A merged passage gives its highest-ranked hit the room first.
 */
export function fitPassages(
  parts: PageParts,
  passages: readonly PageExtractCandidate[],
): PageExtract[] {
  const budget = MAX_PAGE_EVIDENCE_CHARS - parts.head.length;
  const accepted: PageExtract[] = [];
  let held: PagePart[] = parts.passages.map((part) => ({ ...part }));
  const admit = ({ offset, text }: PageExtract, allowCut: boolean): PageExtract | undefined => {
    if (text.length === 0) return undefined;
    const tail = trimToTail({ offset, text, seq: 0 }, parts.head.length);
    if (!tail) return { offset, text };
    const skipped = tail.offset - offset;
    const room = budget - partsSize(held) - PASSAGE_SEPARATOR_CHARS;
    const cut = allowCut && room >= MIN_READ_RANGE_CHARS ? trimToBoundary(tail.text, room) : 0;
    for (const length of [tail.text.length, cut >= MIN_READ_RANGE_CHARS ? cut : 0]) {
      const kept = tail.text.slice(0, length);
      if (kept.length === 0) continue;
      const next = mergeParts([...held, { ...tail, text: kept }]);
      if (partsSize(next) > budget) continue;
      held = next;
      return { offset, text: text.slice(0, skipped + kept.length) };
    }
    return undefined;
  };

  for (const passage of passages) {
    const { preferred } = passage;
    const kept = admit(passage, !preferred) ?? (preferred && admit(preferred, true));
    if (kept) accepted.push(kept);
  }
  return accepted;
}

/**
 * Builds the evidence text of a page from its head and the passages returned to the model: the
 * newest passages first until the evidence cap, merged where they overlap, in reading order.
 */
export function composePageEvidence(parts: PageParts): { text: string; kept: PagePart[] } {
  const budget = MAX_PAGE_EVIDENCE_CHARS - parts.head.length;
  const newest = [...parts.passages]
    .map((part) => trimToTail(part, parts.head.length))
    .filter((part): part is PagePart => part !== null)
    .sort((a, b) => b.seq - a.seq);
  let chosen: PagePart[] = [];
  for (const part of newest) {
    const next = mergeParts([...chosen, part]);
    if (partsSize(next) <= budget) chosen = next;
    else if (chosen.length === 0)
      chosen = [
        { ...part, text: part.text.slice(0, Math.max(0, budget - PASSAGE_SEPARATOR_CHARS)) },
      ];
  }
  const kept = mergeParts(chosen);
  const [first, ...rest] = kept;
  const joined = first?.offset === parts.head.length;
  const marked = (part: PagePart): string => `\n\n[… offset ${part.offset} …]\n${part.text}`;
  return {
    text: `${parts.head}${first ? (joined ? first.text : marked(first)) : ""}${rest.map(marked).join("")}`,
    kept,
  };
}

function trimToTail(part: PagePart, headChars: number): PagePart | null {
  const end = part.offset + part.text.length;
  if (end <= headChars) return null;
  return part.offset >= headChars
    ? part
    : { ...part, offset: headChars, text: part.text.slice(headChars - part.offset) };
}

function mergeParts(parts: readonly PagePart[]): PagePart[] {
  const merged: PagePart[] = [];
  for (const part of [...parts].sort((a, b) => a.offset - b.offset)) {
    const last = merged.at(-1);
    if (last && part.offset <= last.offset + last.text.length) {
      const overlap = last.offset + last.text.length - part.offset;
      merged[merged.length - 1] = {
        ...last,
        text: last.text + part.text.slice(overlap),
        seq: Math.max(last.seq, part.seq),
      };
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

function partsSize(parts: readonly PagePart[]): number {
  return parts.reduce((total, part) => total + part.text.length + PASSAGE_SEPARATOR_CHARS, 0);
}
