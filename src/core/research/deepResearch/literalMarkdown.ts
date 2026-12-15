import { LITERAL_TEXT_BREAK } from "../citationTokens";

const LINE_RUNS = /[\s\p{Cc}]+/gu;
const ADDRESS_SEAMS = /(?=:\/\/)|(?=\.)|(?=@)/giu;
const WWW_LABEL = "www";
const MARKUP_CHARACTERS = /[\\`*_[\]<>&#~=|!$%^]/gu;
const LEADING_MARKER = /^(?:([-+])|(\d{1,9})([.)]))/u;
const IMAGE_MARKERS = /(^|[^!])!+(?=\[)/gu;
const CODE_OPENERS = /[`~]/gu;
const UNSAFE_LINK_SEAMS = /\](?=:|\((?!https?:\/\/))/giu;

/**
 * Returns untrusted text as one line of Markdown that renders as written: no construct starts in
 * it and no address in it becomes a link. A word joiner after every opening bracket also keeps the
 * citation pass over the rendered answer from reading bracketed text as a source.
 */
export function literalMarkdown(text: string): string {
  return text
    .replace(LINE_RUNS, " ")
    .trim()
    .replace(ADDRESS_SEAMS, (seam, offset: number, whole: string) =>
      isAddressSeam(whole, offset) ? LITERAL_TEXT_BREAK : seam,
    )
    .replace(
      MARKUP_CHARACTERS,
      (character) => `${reference(character)}${character === "[" ? LITERAL_TEXT_BREAK : ""}`,
    )
    .replace(LEADING_MARKER, (_marker, sign?: string, digits?: string, delimiter?: string) =>
      sign === undefined ? `${digits}${reference(delimiter!)}` : reference(sign),
    );
}

/**
 * Returns untrusted Markdown that keeps its lines but can run, embed, load or hide nothing. It reads
 * no context, so nothing is exempt as code: every code opener, HTML tag, comment marker, image
 * marker, link definition and link other than a web one is broken.
 */
export function inertMarkdown(text: string): string {
  return text
    .replace(IMAGE_MARKERS, "$1")
    .replaceAll("<", "&lt;")
    .replace(CODE_OPENERS, reference)
    .replaceAll("%%", "&#37;&#37;")
    .replace(UNSAFE_LINK_SEAMS, "]\\");
}

function isAddressSeam(text: string, offset: number): boolean {
  return (
    text[offset] !== "." ||
    text.slice(Math.max(0, offset - WWW_LABEL.length), offset).toLowerCase() === WWW_LABEL
  );
}

function reference(character: string): string {
  return `&#${character.charCodeAt(0)};`;
}
