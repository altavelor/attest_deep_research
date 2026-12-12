interface Container {
  id: number;
  indent: number | null;
}

export interface MarkdownBlockLine {
  start: number;
  end: number;
  content: string;
  container: number;
  containerPrefix: string;
  quotePath: readonly { id: number; prefixEnd: number }[];
  kind: "content" | "boundary" | "continuation" | "indented" | "fenced";
  reference?: { label: string; start: number };
  fenceStart?: string;
  fenceEnd?: true;
}

const QUOTE = / {0,3}> ?/uy;
const LIST_MARKER = / {0,3}(?:[-+*]|\d{1,9}[.)])(?= |$)/uy;
const HEADING = /^ {0,3}#{1,6}(?: |$)/u;
const REFERENCE_DEFINITION = /^ {0,3}\[([^\]]+)\]: *\S/u;
const HTML_BLOCK =
  /^ {0,3}<(?:[!?]|\/?(?:address|article|aside|blockquote|details|div|footer|form|h[1-6]|header|hr|main|nav|ol|p|pre|script|section|style|table|textarea|ul)(?=[ />]|$))/iu;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/u;
const FENCE_CLOSE = /^ {0,3}(`+|~+) *$/u;

export interface MarkdownCodeBlock {
  start: number;
  end: number;
  openerEnd: number;
  info: string | undefined;
  closed: boolean;
  body: string[];
}

/**
 * Lists the fenced and indented code blocks, also inside quotes and list items. A fenced block is
 * closed only by its own closing line; an indented one carries no info string.
 */
export function markdownCodeBlocks(text: string): MarkdownCodeBlock[] {
  const blocks: MarkdownCodeBlock[] = [];
  let fenced: MarkdownCodeBlock | undefined;
  for (const { start, end, content, kind, fenceStart, fenceEnd } of markdownBlockLines(text)) {
    const block = { start, end, openerEnd: end, closed: false };
    if (kind === "indented") {
      const previous = blocks.at(-1);
      if (previous && previous.info === undefined && previous.end === start) {
        previous.end = end;
        previous.body.push(content);
      } else blocks.push({ ...block, info: undefined, closed: true, body: [content] });
    } else if (kind === "fenced" && fenceStart !== undefined) {
      fenced = { ...block, info: fenceStart, body: [] };
      blocks.push(fenced);
    } else if (kind === "fenced" && fenced) {
      fenced.end = end;
      if (fenceEnd) fenced.closed = true;
      else fenced.body.push(content);
    }
  }
  return blocks;
}

/** Reads block containers and fences while retaining each line's original character range. */
export function* markdownBlockLines(text: string): IterableIterator<MarkdownBlockLine> {
  const containers: Container[] = [];
  const quoteIndices: number[] = [];
  let nextContainer = 1;
  let fence: { marker: string; container: number } | undefined;
  let inParagraph = false;

  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n|[\r\n]|$)/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start === end) break;
    const line = expandTabs(match[1]);
    let offset = 0;
    let depth = 0;
    const quotePath: Array<{ id: number; prefixEnd: number }> = [];

    while (depth < containers.length) {
      const { id, indent } = containers[depth];
      if (offset === line.length) {
        depth = quoteIndices[quotePath.length] ?? containers.length;
        break;
      }
      if (indent === null) {
        const consumed = prefixLength(QUOTE, line, offset);
        if (consumed === 0) break;
        offset += consumed;
        quotePath.push({ id, prefixEnd: offset });
      } else {
        const spaces = leadingSpaces(line, offset, indent);
        if (spaces < indent && offset + spaces < line.length) break;
        offset += spaces;
      }
      depth++;
    }

    containers.length = depth;
    quoteIndices.length = quotePath.length;
    const carriedContainer = containers.at(-1)?.id ?? 0;
    let container = carriedContainer;
    if (fence?.container === container) {
      const content = line.slice(offset);
      const marker = content.match(FENCE_CLOSE)?.[1];
      const closing = marker?.[0] === fence.marker[0] && marker.length >= fence.marker.length;
      if (closing) fence = undefined;
      yield {
        start,
        end,
        content: rawContentAt(match[1], offset),
        container,
        containerPrefix: line.slice(0, offset),
        quotePath,
        kind: "fenced",
        ...(closing ? { fenceEnd: true } : {}),
      };
      continue;
    }
    fence = undefined;

    const thematicStart = trailingThematicBreakStart(line);
    while (offset < line.length) {
      const quote = prefixLength(QUOTE, line, offset);
      if (quote > 0) {
        quoteIndices.push(containers.length);
        container = nextContainer++;
        containers.push({ id: container, indent: null });
        offset += quote;
        quotePath.push({ id: container, prefixEnd: offset });
        continue;
      }

      const marker = prefixLength(LIST_MARKER, line, offset);
      if (marker === 0 || offset >= thematicStart) break;
      const padding = leadingSpaces(line, offset + marker, 5);
      const indent = marker + (padding >= 1 && padding <= 4 ? padding : 1);
      container = nextContainer++;
      containers.push({ id: container, indent });
      offset += indent;
    }

    const content = line.slice(offset);
    const containerPrefix = line.slice(0, offset);
    const marker = openingFence(content);
    if (marker) {
      fence = { marker, container };
      inParagraph = false;
      const fenceStart = content.slice(content.indexOf(marker) + marker.length).trim();
      yield {
        start,
        end,
        content,
        container,
        containerPrefix,
        quotePath,
        kind: "fenced",
        fenceStart,
      };
    } else {
      const continuedParagraph = inParagraph && container === carriedContainer;
      const label = continuedParagraph ? undefined : content.match(REFERENCE_DEFINITION)?.[1];
      const reference =
        label === undefined ? undefined : { label, start: start + match[1].indexOf("[") };
      const kind = lineKind(content, offset >= thematicStart, continuedParagraph, reference);
      inParagraph = (kind === "content" || kind === "continuation") && content.trim() !== "";
      yield { start, end, content, container, containerPrefix, quotePath, kind, reference };
    }
  }
}

function expandTabs(line: string): string {
  let extra = 0;
  return line.replace(/\t/gu, (_, offset: number) => {
    const width = 4 - ((offset + extra) % 4);
    extra += width - 1;
    return " ".repeat(width);
  });
}

/** Preserves tabs in fence contents after stripping the expanded Markdown prefix. */
function rawContentAt(line: string, offset: number): string {
  let index = 0;
  let column = 0;
  while (index < line.length && column < offset) {
    column += line[index] === "\t" ? 4 - (column % 4) : 1;
    index += 1;
  }
  return line.slice(index);
}

function prefixLength(pattern: RegExp, line: string, offset: number): number {
  pattern.lastIndex = offset;
  return pattern.exec(line)?.[0].length ?? 0;
}

function leadingSpaces(line: string, offset: number, max: number): number {
  let count = 0;
  while (count < max && line[offset + count] === " ") count++;
  return count;
}

function trailingThematicBreakStart(line: string): number {
  let end = line.length - 1;
  while (line[end] === " ") end--;
  const marker = line[end];
  if (marker !== "-" && marker !== "*" && marker !== "_") return Infinity;
  let count = 0;
  while (line[end] === marker || line[end] === " ") {
    if (line[end] === marker) count++;
    end--;
  }
  return count >= 3 ? end + 1 : Infinity;
}

function openingFence(content: string): string | undefined {
  const opening = content.match(FENCE_OPEN);
  if (!opening) return undefined;
  const marker = opening[1];
  if (marker[0] === "`" && content.includes("`", opening[0].length)) return undefined;
  return marker;
}

function lineKind(
  content: string,
  thematicBreak: boolean,
  continuedParagraph: boolean,
  reference: MarkdownBlockLine["reference"],
): MarkdownBlockLine["kind"] {
  if (content.startsWith("    ")) return continuedParagraph ? "continuation" : "indented";
  if (HEADING.test(content) || thematicBreak || reference || HTML_BLOCK.test(content)) {
    return "boundary";
  }
  return "content";
}
