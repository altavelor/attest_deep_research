import { isMarkdownCodeIndex, markdownCodeRanges } from "@core/research";
import { tidyRemovedCitations } from "./removedCitationTidy";

const BRACKET_TOKEN = /\[([^\]\n]{1,200})\]/gu;
const SHORT_SOURCE_LIST = /^s\d+(?:r\d+)?(?:[ ,]+s\d+(?:r\d+)?)*$/iu;
const SHORT_SOURCE = /^s(\d+)(?:r(\d+))?$/iu;

export interface ExpandedShortSourceCitations {
  text: string;
  removed: number;
}

/**
 * Rewrites the short source tokens a model invents, such as `[s31r1]` or `[s31r1, s32r1]`, to the
 * known revision ids they abbreviate. A short token naming no known revision, or a source with
 * several known revisions and no revision number, leaves the text and is counted as removed.
 */
export function expandShortSourceCitations(
  text: string,
  knownIds: Iterable<string>,
): ExpandedShortSourceCitations {
  const known = new Set(knownIds);
  const codeRanges = markdownCodeRanges(text);
  let removed = 0;
  const removals: number[] = [];
  let shift = 0;
  const expanded = text.replace(BRACKET_TOKEN, (whole, inner: string, start: number) => {
    const label = inner.trim();
    const end = start + whole.length;
    if (
      !SHORT_SOURCE_LIST.test(label) ||
      isMarkdownCodeIndex(start, codeRanges) ||
      text[end] === "(" ||
      text[start - 1] === "!"
    ) {
      return whole;
    }
    const resolved = label
      .split(/[ ,]+/u)
      .map((part) => resolveShortSource(part, known))
      .filter((id): id is string => {
        if (id === undefined) removed += 1;
        return id !== undefined;
      });
    const replacement = [...new Set(resolved)].map((id) => `[${id}]`).join("");
    if (replacement === "") removals.push(start + shift);
    shift += replacement.length - whole.length;
    return replacement;
  });
  return { text: tidyRemovedCitations(expanded, removals), removed };
}

function resolveShortSource(token: string, known: ReadonlySet<string>): string | undefined {
  const [, source, revision] = SHORT_SOURCE.exec(token) ?? [];
  if (source === undefined) return undefined;
  if (revision !== undefined) {
    const id = `source-${Number(source)}:revision-${Number(revision)}`;
    return known.has(id) ? id : undefined;
  }
  const prefix = `source-${Number(source)}:revision-`;
  const revisions = [...known].filter((id) => id.startsWith(prefix));
  return revisions.length === 1 ? revisions[0] : undefined;
}
