const FENCE_LINE = /^[\s>]*(`{3,}|~{3,})(.*)$/u;
const BACKTICK_RUN = /`+/gu;
const LINK = /!?\[[^\][\n]{0,300}\]\([^)\s(]{0,2000}\)/gu;
const CITATION_TOKEN = /\[[^\][\n\s]{8,200}\]/gu;
const BARE_URL = /https?:\/\/\S+/gu;

/**
 * Returns each line of a section with fenced blocks and inline code spans blanked, in time linear
 * in the text. An unclosed fence runs to the end, and a backtick run with no closing run of the
 * same length on its line stays text.
 */
export function proseLines(text: string): string[] {
  let fence: { marker: string; length: number } | null = null;
  return text.split("\n").map((line) => {
    const opening = FENCE_LINE.exec(line);
    if (fence === null) {
      if (!opening || (opening[1]![0] === "`" && opening[2]!.includes("`"))) {
        return withoutInlineCode(line);
      }
      fence = { marker: opening[1]![0]!, length: opening[1]!.length };
      return "";
    }
    const closes =
      opening !== null &&
      opening[1]![0] === fence.marker &&
      opening[1]!.length >= fence.length &&
      opening[2]!.trim() === "";
    if (closes) fence = null;
    return "";
  });
}

/** Returns the text of a section without code, links, images, citation tokens and bare addresses. */
export function plainProse(text: string): string {
  return proseLines(text)
    .join("\n")
    .replace(LINK, " ")
    .replace(CITATION_TOKEN, " ")
    .replace(BARE_URL, " ");
}

function withoutInlineCode(line: string): string {
  const runs = [...line.matchAll(BACKTICK_RUN)].map((run) => ({
    start: run.index,
    end: run.index + run[0].length,
    length: run[0].length,
  }));
  const closer = new Array<number>(runs.length).fill(-1);
  const next = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index--) {
    closer[index] = next.get(runs[index]!.length) ?? -1;
    next.set(runs[index]!.length, index);
  }
  const pieces: string[] = [];
  let copied = 0;
  for (let index = 0; index < runs.length; index++) {
    const close = closer[index]!;
    if (close < 0) continue;
    pieces.push(line.slice(copied, runs[index]!.start), " ");
    copied = runs[close]!.end;
    index = close;
  }
  pieces.push(line.slice(copied));
  return pieces.join("");
}
