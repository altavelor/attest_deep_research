interface CodeSpan {
  start: number;
  end: number;
}

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})([^\n]*)/gm;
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

/** Finds fenced blocks and inline code so page cleanup can preserve their contents verbatim. */
function* markdownCodeSpans(text: string): Iterable<CodeSpan> {
  let cursor = 0;
  let fence: { marker: string; length: number; start: number } | undefined;
  for (const match of text.matchAll(FENCE_LINE)) {
    const [, markers = "", rest = ""] = match;
    const marker = markers[0]!;
    if (fence) {
      if (marker !== fence.marker || markers.length < fence.length || rest.trim()) continue;
      cursor = match.index + match[0].length;
      yield { start: fence.start, end: cursor };
      fence = undefined;
    } else if (marker !== "`" || !rest.includes("`")) {
      yield* inlineCodeSpans(text.slice(cursor, match.index), cursor);
      fence = { marker, length: markers.length, start: match.index };
    }
  }
  if (fence) yield { start: fence.start, end: text.length };
  else yield* inlineCodeSpans(text.slice(cursor), cursor);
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

export function cleanMarkdown(text: string): string {
  const source = text.replace(/\r\n?/g, "\n");
  const kept: string[] = [];
  let pendingLinks: string[] = [];
  let fragments: string[] = [];
  let literal = false;
  const flushLinks = () => {
    if (pendingLinks.length < MIN_LINK_ONLY_LINES) kept.push(...pendingLinks);
    pendingLinks = [];
  };
  const flushLine = () => {
    const line = fragments.join("");
    if (!literal && onlyLinks(line)) {
      pendingLinks.push(line);
    } else {
      if (pendingLinks.length) flushLinks();
      kept.push(line);
    }
    literal = false;
    fragments = [];
  };
  const append = (portion: string, preserve: boolean) => {
    const lines = portion.split("\n");
    fragments.push(preserve ? lines[0]! : lines[0]!.replace(MARKDOWN_IMAGE, ""));
    literal ||= preserve;
    for (let index = 1; index < lines.length; index += 1) {
      flushLine();
      const line = lines[index]!;
      fragments.push(preserve ? line : line.replace(MARKDOWN_IMAGE, ""));
      literal = preserve;
    }
  };

  let cursor = 0;
  for (const span of markdownCodeSpans(source)) {
    append(source.slice(cursor, span.start), false);
    append(source.slice(span.start, span.end), true);
    cursor = span.end;
  }
  append(source.slice(cursor), false);
  flushLine();
  flushLinks();
  return kept.join("\n").trim();
}
