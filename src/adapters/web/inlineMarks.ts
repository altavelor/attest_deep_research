import { decodeHtmlEntities, MARKUP, PageTagReader, tagAttributes } from "./htmlText";
import { isHiddenTag } from "./pageElements";

const PLAIN = String.raw`[^<>"']{0,2000}`;
const REST_OF_TAG = String.raw`${PLAIN}(?:(?:"[^"]{0,2000}"|'[^']{0,2000}')${PLAIN}){0,64}>`;
const inner = (excluded: string, maxTags: number) =>
  String.raw`([^<>]*(?:<(?!\/?(?:${excluded})(?![\w-]))${REST_OF_TAG}[^<>]*){0,${maxTags}})`;
const SUPERSCRIPT = new RegExp(
  String.raw`<sup(?![\w-])${REST_OF_TAG}${inner("sup", 8)}<\/sup\s*>`,
  "iy",
);
const STRUCK = new RegExp(
  String.raw`<(del|s|strike)(?![\w-])${REST_OF_TAG}${inner("del|s|strike", 32)}<\/\1\s*>`,
  "iy",
);
const STRUCK_TAGS = new Set(["del", "s", "strike"]);
const SIGNED_NUMBER = /^[+\-−–]?\p{N}[\p{N}.,]*$/u;
const ORDINAL = /^(?:st|nd|rd|th|er|re|ère|ere|ème|eme|e|o|a)$/iu;
const MAX_POWER_CHARS = 12;
const LOOKBEHIND_CHARS = 120;
const DESCRIPTIVE_ALT = /\p{N}|\S\s+\S+\s+\S/u;
const MAX_ALT_CHARS = 300;

function visibleText(html: string): string {
  return decodeHtmlEntities(html.replace(MARKUP, "")).trim();
}

function followsValue(html: string, offset: number): boolean {
  const before = html.slice(Math.max(0, offset - LOOKBEHIND_CHARS), offset);
  return /[\p{N})\]]$/u.test(before.replace(MARKUP, ""));
}

function markSuperscript(match: string, content: string, offset: number, html: string): string {
  const text = visibleText(content);
  if (text.startsWith("[") || text.length > MAX_POWER_CHARS) return match;
  if (!/[\p{L}\p{N}]/u.test(text) || /^[.,]/.test(text)) return match;
  if (SIGNED_NUMBER.test(text)) {
    return /<a(?![\w-])/i.test(content) ? `[${content}]` : `^${content}`;
  }
  if (ORDINAL.test(text) || /\s/u.test(text) || !followsValue(html, offset)) return match;
  return /^[\p{L}\p{N}]+$/u.test(text) ? `^${content}` : `^(${content})`;
}

function imageDescription(tag: string): string | undefined {
  if (isHiddenTag(tag)) return undefined;
  for (const [name, value] of tagAttributes(tag)) {
    if (name !== "alt") continue;
    const alt = value.trim();
    if (alt.length > MAX_ALT_CHARS || !DESCRIPTIVE_ALT.test(decodeHtmlEntities(alt))) return;
    return ` [image: ${alt.replace(/</g, "&lt;").replace(/>/g, "&gt;")}] `;
  }
  return undefined;
}

/** Replaces visible image tags that have descriptive alt text, leaving comments and scripts alone. */
function withImageDescriptions(html: string): string {
  if (!/<img/i.test(html)) return html;
  const reader = new PageTagReader(html);
  const pieces: string[] = [];
  let cursor = 0;
  while (reader.next()) {
    if (reader.name !== "img" || reader.closing || !reader.hasAttributes) continue;
    const description = imageDescription(html.slice(reader.start, reader.end));
    if (description === undefined) continue;
    pieces.push(html.slice(cursor, reader.start), description);
    cursor = reader.end;
  }
  pieces.push(html.slice(cursor));
  return pieces.join("");
}

function markedElement(html: string, name: string, start: number) {
  if (name === "sup") {
    SUPERSCRIPT.lastIndex = start;
    const match = SUPERSCRIPT.exec(html);
    return (
      match && {
        end: SUPERSCRIPT.lastIndex,
        text: markSuperscript(match[0], match[1], start, html),
      }
    );
  }
  STRUCK.lastIndex = start;
  const match = STRUCK.exec(html);
  if (!match) return null;
  const text = visibleText(match[2]) ? ` ~~${match[2]}~~ ` : match[0];
  return { end: STRUCK.lastIndex, text };
}

/**
 * Writes superscripts, struck-out text and descriptive image alt text in a form that survives the
 * removal of tags, so that an exponent or a replaced value does not merge into the figure next to it.
 * An element is matched only where the tag reader finds its opening tag, never inside an attribute.
 */
export function markInlineMeaning(source: string): string {
  const html = withImageDescriptions(source);
  if (!/<(?:sup|del|s|strike)[\s>]/i.test(html)) return html;
  const reader = new PageTagReader(html);
  const pieces: string[] = [];
  let cursor = 0;
  while (reader.next()) {
    const { name, start } = reader;
    if (reader.closing || (name !== "sup" && !STRUCK_TAGS.has(name))) continue;
    const marked = markedElement(html, name, start);
    if (!marked) continue;
    pieces.push(html.slice(cursor, start), marked.text);
    cursor = marked.end;
    reader.end = marked.end;
  }
  pieces.push(html.slice(cursor));
  return pieces.join("");
}
