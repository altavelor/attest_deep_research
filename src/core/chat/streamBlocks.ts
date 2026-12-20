export interface StreamBlocks {
  settled: string[];
  tail: string;
}

const FENCE_OPEN = /^\s*(`{3,}|~{3,})/u;

/**
 * Splits streamed Markdown at blank lines that sit outside code fences. Every block but the last is
 * settled, because later text can only start a new block, so a caller can render it once; the last
 * block, which more text may still extend, is the tail. A block that starts indented after a blank
 * line continues the block before it, since it may belong to a list item or a quote.
 */
export function splitStreamBlocks(markdown: string): StreamBlocks {
  const blocks: string[][] = [];
  let current: string[] = [];
  let blanks: string[] = [];
  let fence: string | null = null;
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
    if (blanks.length > 0 && !/^\s/u.test(line)) {
      blocks.push(current);
      current = [];
    } else {
      current.push(...blanks);
    }
    blanks = [];
    current.push(line);
    const opened = FENCE_OPEN.exec(line)?.[1];
    if (opened !== undefined) fence = opened;
  }
  if (current.length > 0) blocks.push(current);
  const texts = blocks.map((block) => block.join("\n"));
  return { settled: texts.slice(0, -1), tail: texts.at(-1) ?? "" };
}

function closesFence(line: string, fence: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= fence.length && trimmed === fence[0]!.repeat(trimmed.length);
}
