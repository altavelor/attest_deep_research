export interface StartRule {
  notAfter?: RegExp;
  accepts?: (match: RegExpExecArray) => boolean;
}

/**
 * Returns the code point that ends the text before an index, or an empty string at the start of the
 * text. It stands in for a lookbehind of one character, which iOS before 16.4 cannot compile.
 */
export function characterBefore(text: string, index: number): string {
  if (index <= 0) return "";
  const last = text.charCodeAt(index - 1);
  const isLowSurrogate = last >= 0xdc00 && last <= 0xdfff;
  if (isLowSurrogate && index >= 2) {
    const first = text.charCodeAt(index - 2);
    if (first >= 0xd800 && first <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

function nextCodePoint(text: string, index: number): number {
  return index + ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
}

/**
 * Yields the matches of a pattern whose start the rule accepts, as a pattern with a lookbehind at
 * its start would. A refused start resumes the search one code point later and skips every start
 * that follows a refused character without matching there, so a long run costs one pass.
 */
export function* matchesWithStart(
  text: string,
  pattern: RegExp,
  rule: StartRule,
): Generator<RegExpExecArray> {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const scanner = new RegExp(pattern.source, flags);
  const refuses = (index: number) => rule.notAfter?.test(characterBefore(text, index)) === true;
  for (let match = scanner.exec(text); match !== null; match = scanner.exec(text)) {
    if (!refuses(match.index) && (rule.accepts?.(match) ?? true)) {
      if (match[0] === "") scanner.lastIndex += 1;
      yield match;
      continue;
    }
    let next = nextCodePoint(text, match.index);
    while (next < text.length && refuses(next)) next = nextCodePoint(text, next);
    scanner.lastIndex = next;
  }
}

/** Replaces the matches that {@link matchesWithStart} yields and keeps the text between them. */
export function replaceWithStart(
  text: string,
  pattern: RegExp,
  rule: StartRule,
  replacement: (match: RegExpExecArray) => string,
): string {
  let result = "";
  let copiedUpTo = 0;
  for (const match of matchesWithStart(text, pattern, rule)) {
    result += text.slice(copiedUpTo, match.index) + replacement(match);
    copiedUpTo = match.index + match[0].length;
  }
  return result + text.slice(copiedUpTo);
}
