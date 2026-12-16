import { decodeHtmlEntities, MARKUP, tagAttributes } from "./htmlText";

const SUPERSCRIPT =
  /<sup(?:\s[^<>]*)?>([^<>]*(?:<(?!\/?sup(?![\w-]))[^<>]*>[^<>]*){0,8})<\/sup\s*>/gi;
const STRUCK =
  /<(del|s|strike)(?:\s[^<>]*)?>([^<>]*(?:<(?!\/?(?:del|s|strike)(?![\w-]))[^<>]*>[^<>]*){0,32})<\/\1\s*>/gi;
const SIGNED_NUMBER = /^[+\-−–]?[\p{N}.,]+$/u;
const ORDINAL = /^(?:st|nd|rd|th|er|re|e|o|a|[™®©†‡*]+)$/iu;
const MAX_POWER_CHARS = 12;
const LOOKBEHIND_CHARS = 120;
const IMAGE = /<img(?![\w-])[^<>]*>/gi;
const DESCRIPTIVE_ALT = /\p{N}|\S\s+\S+\s+\S/u;
const MAX_ALT_CHARS = 300;

function describeImage(tag: string): string {
  for (const [name, value] of tagAttributes(tag)) {
    if (name !== "alt") continue;
    const alt = value.trim();
    const described = alt.length <= MAX_ALT_CHARS && DESCRIPTIVE_ALT.test(decodeHtmlEntities(alt));
    return described ? ` [image: ${alt}] ` : tag;
  }
  return tag;
}

function visibleText(html: string): string {
  return decodeHtmlEntities(html.replace(MARKUP, "")).trim();
}

function followsValue(html: string, offset: number): boolean {
  const before = html.slice(Math.max(0, offset - LOOKBEHIND_CHARS), offset);
  return /[\p{N})\]]$/u.test(before.replace(MARKUP, ""));
}

function markSuperscript(match: string, inner: string, offset: number, html: string): string {
  const text = visibleText(inner);
  if (!text || text.startsWith("[") || text.length > MAX_POWER_CHARS) return match;
  if (SIGNED_NUMBER.test(text)) {
    return /<a(?![\w-])/i.test(inner) ? `[${inner}]` : `^${inner}`;
  }
  if (ORDINAL.test(text) || /\s/u.test(text) || !followsValue(html, offset)) return match;
  return /^[\p{L}\p{N}]+$/u.test(text) ? `^${inner}` : `^(${inner})`;
}

/**
 * Writes superscripts, struck-out text and descriptive image alt text in a form that survives the
 * removal of tags, so that an exponent or a replaced value does not merge into the figure next to it.
 */
export function markInlineMeaning(source: string): string {
  const html = /<img/i.test(source) ? source.replace(IMAGE, describeImage) : source;
  const raised = /<sup/i.test(html) ? html.replace(SUPERSCRIPT, markSuperscript) : html;
  if (!/<(?:del|s|strike)[\s>]/i.test(raised)) return raised;
  return raised.replace(STRUCK, (match, _tag, inner: string) =>
    visibleText(inner) ? ` ~~${inner}~~ ` : match,
  );
}
