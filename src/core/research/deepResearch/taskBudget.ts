import { escapePromptText } from "./promptText";

/**
 * Escapes each text for a tag-framed prompt and cuts them to fit the character budget together.
 * Short texts stay whole and the longer ones share what is left evenly, and a cut falls between
 * source characters, so it never splits an escape sequence or a surrogate pair.
 */
export function fitEscapedTexts(texts: readonly string[], budget: number): string[] {
  const lengths = texts.map(escapedLength);
  const allowances = texts.map(() => 0);
  const order = lengths.map((_, index) => index).sort((a, b) => lengths[a]! - lengths[b]!);
  let remaining = Math.max(0, budget);
  order.forEach((index, position) => {
    const share = Math.floor(remaining / (order.length - position));
    allowances[index] = Math.min(lengths[index]!, share);
    remaining -= allowances[index]!;
  });
  return texts.map((text, index) => cutEscaped(text, allowances[index]!));
}

function escapedLength(text: string): number {
  return escapePromptText(text).length;
}

function cutEscaped(text: string, max: number): string {
  let cut = "";
  for (const char of text) {
    const escaped = escapePromptText(char);
    if (cut.length + escaped.length > max) break;
    cut += escaped;
  }
  return cut;
}
