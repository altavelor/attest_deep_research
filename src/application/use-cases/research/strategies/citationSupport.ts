const STEM_LENGTH = 5;
const MIN_WORD_LENGTH = 3;
const CLAIM_WINDOW_CHARS = 240;

const ENTITIES: Record<string, string> = {
  quot: '"',
  amp: "&",
  lt: "<",
  gt: ">",
  apos: "'",
  nbsp: " ",
};

const STOP_WORDS = new Set(
  (
    "the and for are was were with that this from have has had not but can will its their there than then they them into over under about also such when which who how what why " +
    "как для при что это так его ее её или они она оно были был была было быть есть уже еще ещё только если чем под над про без все всё все этот эта эти этом тоже также который которая которые которых"
  ).split(" "),
);

const SENTENCE_END = /[.!?;:]\s|\n/gu;
const BRACKET_TOKEN = /\[[^\]\n]{1,200}\](?:\([^)\n]*\))?/gu;

/** Removes HTML tags and decodes the common entities so search snippets read as plain text. */
export function plainSourceText(text: string): string {
  return text
    .replace(/<[^>]*>/gu, " ")
    .replace(
      /&(?:#(\d{1,6})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/giu,
      (whole: string, dec: string | undefined, hex: string | undefined, name: string) => {
        const code = dec ? Number(dec) : hex ? Number.parseInt(hex, 16) : undefined;
        if (code !== undefined) {
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
        }
        return ENTITIES[name.toLowerCase()] ?? whole;
      },
    );
}

/**
 * Returns the distinct content stems of a text: lower-cased words without stop words, cut to the
 * first five letters so inflected forms and paraphrases of one word share a stem. Digit runs are
 * kept whole.
 */
export function contentStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const word of plainSourceText(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)) {
    if (/^\p{N}+$/u.test(word)) {
      stems.add(word);
    } else if (word.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(word)) {
      stems.add(word.slice(0, STEM_LENGTH));
    }
  }
  return stems;
}

/**
 * Returns the sentence or list item that ends at a citation, or null when the citation is a
 * pointer such as "available here:" rather than the support for a statement. Neighbouring citation
 * tokens are skipped, and the result is at most 240 characters.
 */
export function claimBefore(textBeforeCitation: string): string | null {
  const segments = textBeforeCitation.split(BRACKET_TOKEN);
  let segment = "";
  while (segments.length > 0 && segment.trim() === "") {
    segment = segments.pop() ?? "";
  }
  const trimmed = segment.trimEnd();
  if (trimmed.endsWith(":")) return null;
  const body = trimmed.replace(/[.!?;]+$/u, "");
  let start = 0;
  for (const match of body.matchAll(SENTENCE_END)) {
    start = (match.index ?? 0) + match[0].length;
  }
  return body.slice(Math.max(start, body.length - CLAIM_WINDOW_CHARS));
}

/**
 * Returns the dominant writing system of a text, Cyrillic or Latin, or null when neither has at
 * least three letters. Wording in different scripts cannot be compared by word stems.
 */
export function dominantScript(text: string): "cyrillic" | "latin" | null {
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (Math.max(cyrillic, latin) < MIN_WORD_LENGTH) return null;
  return cyrillic > latin ? "cyrillic" : "latin";
}

/** Returns the share of the claim's stems that the supporting text also contains. */
export function coverage(claim: ReadonlySet<string>, support: ReadonlySet<string>): number {
  if (claim.size === 0) return 0;
  let shared = 0;
  for (const stem of claim) {
    if (support.has(stem)) shared += 1;
  }
  return shared / claim.size;
}
