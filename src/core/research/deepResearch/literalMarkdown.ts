import { LITERAL_TEXT_BREAK } from "../citationTokens";

const LINE_RUNS = /[\s\p{Cc}]+/gu;
const ADDRESS_SEAMS = /(?=:\/\/)|(?<=\bwww)(?=\.)|(?=@)/giu;
const MARKUP_CHARACTERS = /[\\`*_[\]<>&#~=|!$%^]/gu;
const LEADING_MARKER = /^[-+]|(?<=^\d{1,9})[.)]/u;

/**
 * Returns untrusted text as one line of Markdown that renders as written: no construct starts in
 * it and no address in it becomes a link. A word joiner after every opening bracket also keeps the
 * citation pass over the rendered answer from reading bracketed text as a source.
 */
export function literalMarkdown(text: string): string {
  return text
    .replace(LINE_RUNS, " ")
    .trim()
    .replace(ADDRESS_SEAMS, LITERAL_TEXT_BREAK)
    .replace(
      MARKUP_CHARACTERS,
      (character) => `${reference(character)}${character === "[" ? LITERAL_TEXT_BREAK : ""}`,
    )
    .replace(LEADING_MARKER, reference);
}

function reference(character: string): string {
  return `&#${character.charCodeAt(0)};`;
}
