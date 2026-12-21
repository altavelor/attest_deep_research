export interface StreamBlocks {
  settled: string[];
  tail: string;
}

const FENCE_OPEN = /^\s*(`{3,}|~{3,})/u;
const MATH_FENCE = "$$";
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/u;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/u;

/**
 * Splits streamed Markdown at blank lines that sit outside code and math fences. Every block but the
 * last is settled, because later text can only start a new block, so a caller can render it once;
 * the last block, which more text may still extend, is the tail. A block that starts indented after
 * a blank line, or a list item after a blank line inside a list, continues the block before it. A
 * document with reference or footnote definitions is not split, since a definition changes how text
 * in any other block renders.
 */
export function splitStreamBlocks(markdown: string): StreamBlocks {
  const blocks: string[][] = [];
  let current: string[] = [];
  let blanks: string[] = [];
  let fence: string | null = null;
  let inList = false;
  let hasDefinition = false;
  for (const line of markdown.split("\n")) {
    if (fence !== null) {
      current.push(line);
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (line.trim() === "") {
      if (current.length > 0) blanks.push(line);
      continue;
    }
    const item = LIST_ITEM.test(line);
    if (blanks.length > 0 && !/^\s/u.test(line) && !(item && inList)) {
      blocks.push(current);
      current = [];
      inList = false;
    } else {
      current.push(...blanks);
    }
    blanks = [];
    current.push(line);
    if (item) inList = true;
    if (DEFINITION.test(line)) hasDefinition = true;
    const opened = line.trim() === MATH_FENCE ? MATH_FENCE : FENCE_OPEN.exec(line)?.[1];
    if (opened !== undefined) fence = opened;
  }
  if (hasDefinition) return { settled: [], tail: markdown };
  if (current.length > 0) blocks.push(current);
  const texts = blocks.map((block) => block.join("\n"));
  return { settled: texts.slice(0, -1), tail: texts.at(-1) ?? "" };
}

function closesFence(line: string, fence: string): boolean {
  const trimmed = line.trim();
  if (fence === MATH_FENCE) return trimmed === MATH_FENCE;
  return trimmed.length >= fence.length && trimmed === fence[0].repeat(trimmed.length);
}
