import { validatePublicWebUrl } from "@application/sources";
import { MAX_PAGE_LINKS, type PageLink } from "@core/web";
import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, MARKUP, tagAttributes, withoutCommentsAndCode } from "./htmlText";

const ANCHOR_OPENING = /<a(?![\w-])[^<>]*>/gi;
const ANCHOR_BOUNDARY = /<\/?a(?![\w-])/gi;
const MAX_LABEL_SOURCE_CHARS = 2_000;
const MAX_LABEL_CHARS = 120;
const MAX_URL_CHARS = 512;

function resolvedLink(href: string, baseUrl: string): string | undefined {
  if (!href || href.startsWith("#")) return undefined;
  try {
    const safe = validatePublicWebUrl(new URL(href, baseUrl).toString());
    return safe.ok && safe.url.length <= MAX_URL_CHARS ? safe.url : undefined;
  } catch {
    return undefined;
  }
}

function anchorText(html: string, start: number): string {
  ANCHOR_BOUNDARY.lastIndex = start;
  const end = ANCHOR_BOUNDARY.exec(html)?.index ?? html.length;
  const inner = html.slice(start, Math.min(end, start + MAX_LABEL_SOURCE_CHARS));
  return decodeHtmlEntities(inner.replace(MARKUP, " "));
}

/**
 * Collects the public addresses a page links to, each once, with the text of its first link. They
 * are kept beside the page text and never written into it.
 */
export function extractPageLinks(html: string, baseUrl: string): PageLink[] {
  if (!/<a(?![\w-])/i.test(html)) return [];
  const markup = withoutCommentsAndCode(html);
  const self = resolvedLink(baseUrl, baseUrl);
  const links = new Map<string, PageLink>();
  for (const match of markup.matchAll(ANCHOR_OPENING)) {
    const attributes = new Map(tagAttributes(match[0]));
    const url = resolvedLink(decodeHtmlEntities(attributes.get("href") ?? "").trim(), baseUrl);
    if (!url || url === self || links.has(url)) continue;
    const label =
      normalizeInlineWhitespace(anchorText(markup, match.index + match[0].length)) ||
      normalizeInlineWhitespace(
        decodeHtmlEntities(attributes.get("aria-label") || attributes.get("title") || ""),
      );
    if (!label) continue;
    links.set(url, { text: label.slice(0, MAX_LABEL_CHARS), url });
    if (links.size === MAX_PAGE_LINKS) break;
  }
  return [...links.values()];
}
