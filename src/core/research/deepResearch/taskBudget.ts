import { escapePromptText } from "./promptText";

interface EscapedTextOptions {
  maxLengths?: readonly number[];
  markCuts?: boolean;
}

/**
 * Escapes each text for a tag-framed prompt and cuts them to fit the character budget together.
 * Short texts stay whole and the longer ones share what is left evenly, and a cut falls between
 * source characters, so it never splits an escape sequence or a surrogate pair.
 */
export function fitEscapedTexts(
  texts: readonly string[],
  budget: number,
  { maxLengths = [], markCuts = false }: EscapedTextOptions = {},
): string[] {
  const escapedTexts = texts.map(escapePromptText);
  const lengths = escapedTexts.map(({ length }, index) =>
    Math.min(length, maxLengths[index] ?? length),
  );
  const allowances = texts.map(() => 0);
  const order = lengths.map((_, index) => index).sort((a, b) => lengths[a]! - lengths[b]!);
  let remaining = Math.max(0, budget);
  order.forEach((index, position) => {
    const share = Math.floor(remaining / (order.length - position));
    allowances[index] = Math.min(lengths[index]!, share);
    remaining -= allowances[index]!;
  });
  return texts.map((text, index) => {
    const allowance = allowances[index]!;
    const escaped = escapedTexts[index]!;
    if (escaped.length <= allowance) return escaped;
    const marker = markCuts && allowance > 0 ? "…" : "";
    return cutEscaped(text, allowance - marker.length) + marker;
  });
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
