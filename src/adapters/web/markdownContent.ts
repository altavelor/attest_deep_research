interface CodeSpan {
  start: number;
  end: number;
}

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE_PREFIX = / {0,3}>[ \t]?/y;
const CODE_INDENT = /^(?: {4}| {0,3}\t)/;
const INLINE_BOUNDARY = /`+|\n[ \t]*\n/g;

function escaped(text: string, index: number): boolean {
  let start = index;
  while (text[start - 1] === "\\") start -= 1;
  return (index - start) % 2 === 1;
}

/** Matches equal-length backtick runs within a paragraph in one pass in each direction. */
function inlineCodeSpans(text: string, offset: number): CodeSpan[] {
  const tokens = Array.from(text.matchAll(INLINE_BOUNDARY));
  const pairs: (number | undefined)[] = [];
  const following = new Map<number, number>();
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index]![0];
    if (token[0] === "\n") {
      following.clear();
    } else {
      pairs[index] = following.get(token.length);
      following.set(token.length, index);
    }
  }

  const spans: CodeSpan[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const opening = tokens[index]!;
    const pair = pairs[index];
    if (pair === undefined || escaped(text, opening.index)) continue;
    const closing = tokens[pair]!;
    spans.push({ start: offset + opening.index, end: offset + closing.index + closing[0].length });
    index = pair;
  }
  return spans;
}

interface CodeBlock {
  start: number;
  depth: number;
  marker?: string;
  length?: number;
}

function quotePrefix(line: string): { content: string; depth: number } {
  let next = 0;
  let depth = 0;
  QUOTE_PREFIX.lastIndex = 0;
  while (QUOTE_PREFIX.exec(line)) {
    next = QUOTE_PREFIX.lastIndex;
    depth += 1;
  }
  return { content: line.slice(next), depth };
}

/** Locates fenced and indented blocks while respecting their block quote depth. */
function* codeBlocks(text: string): Iterable<CodeSpan> {
  let block: CodeBlock | undefined;
  let paragraphDepth: number | undefined;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline >= 0 ? newline : text.length;
    const { content, depth } = quotePrefix(text.slice(start, end));
    const fence = FENCE_LINE.exec(content);
    const markers = fence?.[1];
    const rest = fence?.[2] ?? "";
    const blank = !content.trim();
    const indented = CODE_INDENT.test(content);

    if (block?.marker && depth >= block.depth) {
      if (
        depth === block.depth &&
        markers?.[0] === block.marker &&
        markers.length >= block.length! &&
        !rest.trim()
      ) {
        yield { start: block.start, end };
        block = undefined;
      }
      start = end + 1;
      continue;
    }
    if (block && !block.marker && depth === block.depth && (blank || indented)) {
      start = end + 1;
      continue;
    }
    if (block) {
      yield { start: block.start, end: start - 1 };
      block = undefined;
    }
    if (markers && (markers[0] !== "`" || !rest.includes("`"))) {
      block = { start, depth, marker: markers[0], length: markers.length };
      paragraphDepth = undefined;
    } else if (indented && !blank && paragraphDepth !== depth) {
      block = { start, depth };
      paragraphDepth = undefined;
    } else {
      paragraphDepth = blank ? undefined : depth;
    }
    start = end + 1;
  }
  if (block) yield { start: block.start, end: text.length };
}

/** Finds code spans in document order so inline code inside an image label can be masked. */
function* markdownCodeSpans(text: string): Iterable<CodeSpan> {
  let cursor = 0;
  for (const block of codeBlocks(text)) {
    yield* inlineCodeSpans(text.slice(cursor, block.start), cursor);
    yield block;
    cursor = block.end;
  }
  yield* inlineCodeSpans(text.slice(cursor), cursor);
}

const MIN_LINK_ONLY_LINES = 3;

const LABEL = String.raw`\[(?:\\[^\r\n]|[^[\]\\\r\n])*\]`;
const DESTINATION = String.raw`\((?:\\[^\r\n]|[^()\\\r\n]|\((?:\\[^\r\n]|[^()\\\r\n])*\))*\)`;
const MARKDOWN_LINK = `${LABEL}(?:${DESTINATION}|${LABEL})`;
const MARKDOWN_IMAGE = new RegExp(`!${MARKDOWN_LINK}`, "g");
const LINK_ONLY_ITEM = new RegExp(`(?:${MARKDOWN_LINK}|<https?://[^<>\\s]+>)\\s*`, "iy");
const LIST_PREFIX = /^(?:[-+*]|\d+[.)])\s+/u;

function onlyLinks(text: string): boolean {
  const items = text.trim().replace(LIST_PREFIX, "");
  LINK_ONLY_ITEM.lastIndex = 0;
  for (let match = LINK_ONLY_ITEM.exec(items); match; match = LINK_ONLY_ITEM.exec(items)) {
    if (LINK_ONLY_ITEM.lastIndex === items.length) return true;
  }
  return false;
}

function maskCode(source: string, code: CodeSpan[]): string {
  if (code.length === 0) return source;
  const pieces: string[] = [];
  let cursor = 0;
  for (const { start, end } of code) {
    pieces.push(source.slice(cursor, start));
    pieces.push(source.slice(start, end).replace(/[^\n]+/g, (part) => " ".repeat(part.length)));
    cursor = end;
  }
  pieces.push(source.slice(cursor));
  return pieces.join("");
}

export function cleanMarkdown(text: string): string {
  const source = text.replace(/\r\n?/g, "\n");
  const code = Array.from(markdownCodeSpans(source));
  const kept: string[] = [];
  let pendingLinks: string[] = [];
  let fragments: string[] = [];
  let literal = false;
  let lastContent = 0;
  let lastLiteral = false;
  const emit = (line: string, preserve: boolean) => {
    const content = !preserve && kept.length === 0 ? line.trimStart() : line;
    if (content || preserve || kept.length) kept.push(content);
    if (preserve || content.trimEnd()) {
      lastContent = kept.length;
      lastLiteral = preserve;
    }
  };
  const flushLinks = () => {
    if (pendingLinks.length < MIN_LINK_ONLY_LINES) {
      for (const line of pendingLinks) emit(line, false);
    }
    pendingLinks = [];
  };
  const flushLine = () => {
    const line = fragments.join("");
    if (!literal && onlyLinks(line)) {
      pendingLinks.push(line);
    } else {
      if (pendingLinks.length) flushLinks();
      emit(line, literal);
    }
    literal = false;
    fragments = [];
  };
  const append = (portion: string, preserve: boolean) => {
    const lines = portion.split("\n");
    fragments.push(lines[0]!);
    literal ||= preserve;
    for (let index = 1; index < lines.length; index += 1) {
      flushLine();
      fragments.push(lines[index]!);
      literal = preserve;
    }
  };

  let cursor = 0;
  let codeIndex = 0;
  const appendUntil = (end: number) => {
    while (codeIndex < code.length && code[codeIndex]!.end <= end) {
      const span = code[codeIndex++]!;
      append(source.slice(cursor, span.start), false);
      append(source.slice(span.start, span.end), true);
      cursor = span.end;
    }
    append(source.slice(cursor, end), false);
    cursor = end;
  };

  for (const image of maskCode(source, code).matchAll(MARKDOWN_IMAGE)) {
    if (escaped(source, image.index)) continue;
    appendUntil(image.index);
    cursor = image.index + image[0].length;
    while (codeIndex < code.length && code[codeIndex]!.start < cursor) codeIndex += 1;
  }
  appendUntil(source.length);
  flushLine();
  flushLinks();
  kept.length = lastContent;
  if (lastContent && !lastLiteral) kept[lastContent - 1] = kept[lastContent - 1]!.trimEnd();
  return kept.join("\n");
}
