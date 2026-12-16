import { decodeHtmlEntities, MARKUP, PageTagReader, tagAttributes } from "./htmlText";
import { isHiddenTag } from "./pageElements";

const PLAIN = String.raw`[^<>"']{0,2000}`;
const REST_OF_TAG = String.raw`${PLAIN}(?:(?:"[^"]{0,2000}"|'[^']{0,2000}')${PLAIN}){0,64}>`;
const inner = (excluded: string, maxTags: number) =>
  String.raw`([^<>]*(?:<(?!\/?(?:${excluded})(?![\w-]))${REST_OF_TAG}[^<>]*){0,${maxTags}})`;
const SUPERSCRIPT = new RegExp(
  String.raw`<sup(?![\w-])${REST_OF_TAG}${inner("sup", 8)}<\/sup\s*>`,
  "gi",
);
const STRUCK = new RegExp(
  String.raw`<(del|s|strike)(?![\w-])${REST_OF_TAG}${inner("del|s|strike", 32)}<\/\1\s*>`,
  "gi",
);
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

/**
 * Writes superscripts, struck-out text and descriptive image alt text in a form that survives the
 * removal of tags, so that an exponent or a replaced value does not merge into the figure next to it.
 */
export function markInlineMeaning(source: string): string {
  const html = withImageDescriptions(source);
  const raised = /<sup/i.test(html) ? html.replace(SUPERSCRIPT, markSuperscript) : html;
  if (!/<(?:del|s|strike)[\s>]/i.test(raised)) return raised;
  return raised.replace(STRUCK, (match, _tag, content: string) =>
    visibleText(content) ? ` ~~${content}~~ ` : match,
  );
}
