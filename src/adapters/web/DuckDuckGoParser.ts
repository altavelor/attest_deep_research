import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, stripHtml } from "./htmlText";
import { stripImageAnchors, type PageImageTag } from "./images/imageAnchors";
import { readableMainContent } from "./mainContent";
import { declaredPageDates } from "./pageDates";
import { embeddedSeries } from "./scriptData";

export interface DuckDuckGoResult {
  title: string;
  url: string;
  snippet: string;
}

interface HtmlAnchor {
  attributes: Record<string, string>;
  innerHtml: string;
}

export function parseDuckDuckGoResults(html: string): DuckDuckGoResult[] {
  const blockResults = parseResultBlocks(html)
    .map((block) => parseDuckDuckGoResultBlock(block))
    .filter((result): result is DuckDuckGoResult => result !== null);

  return blockResults.length > 0 ? blockResults : parseLegacyDuckDuckGoResults(html);
}

const CHALLENGE_MARKERS = [/\banomaly\.js\b/i, /\banomaly-modal\b/i, /\bdeep_dark_challenge\b/i];

/**
 * Detect the DuckDuckGo anti-bot interstitial that is served instead of the
 * result list. Such a page parses to zero results, which is indistinguishable
 * from an empty query unless the caller recognises the challenge markers.
 */
export function isDuckDuckGoChallengePage(html: string): boolean {
  return CHALLENGE_MARKERS.some((marker) => marker.test(html));
}

export interface PageMetadata {
  title?: string;
  description?: string;
  siteName?: string;
  author?: string;
  publishedTime?: string;
  language?: string;
  canonicalUrl?: string;
}

/** Parse lightweight head metadata (title / Open Graph / author / published) from raw HTML. */
export function extractPageMetadata(html: string): PageMetadata {
  const head = html.split(/<\/head>/i, 1)[0] ?? html;
  const metas = parseMetaTags(head);

  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = metas.get(key);
      if (value) return value;
    }
    return undefined;
  };

  const metadata: PageMetadata = {
    title: pick("og:title", "twitter:title") ?? parseTitleTag(head),
    description: pick("og:description", "twitter:description", "description"),
    siteName: pick("og:site_name", "application-name"),
    author: pick("author", "article:author"),
    publishedTime: pick("article:published_time", "datepublished", "date"),
    language: parseHtmlLang(html),
    canonicalUrl: parseCanonicalLink(head) ?? pick("og:url"),
  };

  for (const key of Object.keys(metadata) as (keyof PageMetadata)[]) {
    if (!metadata[key]) delete metadata[key];
  }
  return metadata;
}

function parseMetaTags(html: string): Map<string, string> {
  const metas = new Map<string, string>();
  const pattern = /<meta\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const attributes = parseAttributes(match[1]);
    const key = (attributes.property ?? attributes.name ?? attributes.itemprop)?.toLowerCase();
    const content = attributes.content;
    if (key && content && !metas.has(key)) {
      metas.set(key, normalizeInlineWhitespace(content));
    }
  }
  return metas;
}

function parseTitleTag(html: string): string | undefined {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return undefined;
  const title = normalizeInlineWhitespace(stripHtml(match[1]));
  return title.length > 0 ? title : undefined;
}

function parseHtmlLang(html: string): string | undefined {
  const match = /<html\b[^>]*\blang\s*=\s*(["'])(.*?)\1/i.exec(html);
  const lang = match ? normalizeInlineWhitespace(match[2]) : "";
  return lang.length > 0 ? lang : undefined;
}

function parseCanonicalLink(html: string): string | undefined {
  const pattern = /<link\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const attributes = parseAttributes(match[1]);
    if (attributes.rel?.toLowerCase() === "canonical" && attributes.href) {
      const href = attributes.href.trim();
      if (href.length > 0) return href;
    }
  }
  return undefined;
}

export interface ReadablePage {
  text: string;
  images: Array<{ tag: PageImageTag; offset: number }>;
}

/**
 * Reads the text of a page and the image tags that sat in it, each with its offset in that text.
 * Anchors are removed before the text is cut, so the offsets stay valid for what is kept.
 */
export function extractReadablePage(html: string, maxLength: number): ReadablePage {
  const { text: anchored, tags } = readableMainContent(html);
  const series = embeddedSeries(html);
  if (!anchored) return { text: series.slice(0, maxLength), images: [] };
  const main = tags.length ? stripImageAnchors(anchored) : { text: anchored, anchors: [] };
  const dates = declaredPageDates(html);
  const full = [dates, main.text, series].filter(Boolean).join("\n\n");
  const text = full.slice(0, maxLength);
  const shift = dates ? dates.length + 2 : 0;
  const placed = new Set<number>();
  const images: ReadablePage["images"] = [];
  for (const { index, offset } of main.anchors) {
    const at = offset + shift;
    if (at > text.length || (at === text.length && text.length < full.length)) break;
    const tag = tags[index];
    if (!tag || placed.has(index)) continue;
    placed.add(index);
    images.push({ tag, offset: at });
  }
  return { text, images };
}

export function extractReadableText(html: string, maxLength: number): string {
  return extractReadablePage(html, maxLength).text;
}

function parseDuckDuckGoResultBlock(html: string): DuckDuckGoResult | null {
  const anchors = parseAnchors(html);
  const resultAnchor = anchors.find((anchor) => hasClass(anchor.attributes.class, "result__a"));

  if (!resultAnchor) {
    return null;
  }

  return resultFromAnchor(resultAnchor, anchors);
}

function parseLegacyDuckDuckGoResults(html: string): DuckDuckGoResult[] {
  const anchors = parseAnchors(html);

  return anchors
    .filter((anchor) => hasClass(anchor.attributes.class, "result__a"))
    .map((anchor, index) => resultFromAnchor(anchor, anchors.slice(index + 1)))
    .filter((result): result is DuckDuckGoResult => result !== null);
}

function resultFromAnchor(
  resultAnchor: HtmlAnchor,
  snippetAnchors: HtmlAnchor[],
): DuckDuckGoResult | null {
  const href = resultAnchor.attributes.href;
  const url = href ? decodeDuckDuckGoResultUrl(href) : "";
  if (!url || !isHttpUrl(url)) {
    return null;
  }

  return {
    url,
    title: normalizeInlineWhitespace(stripHtml(resultAnchor.innerHtml)),
    snippet: parseResultSnippet(snippetAnchors),
  };
}

function parseResultBlocks(html: string): string[] {
  const blocks: string[] = [];
  const blockPattern =
    /<div\b[^>]*class=(["'])[^"']*\bresult\b[^"']*\1[^>]*>[\s\S]*?(?=<div\b[^>]*class=(["'])[^"']*\bresult\b[^"']*\2|<\/body>|<\/html>|$)/gi;
  let match: RegExpExecArray | null;

  while ((match = blockPattern.exec(html)) !== null) {
    blocks.push(match[0]);
  }

  return blocks;
}

function parseResultSnippet(anchors: HtmlAnchor[]): string {
  const snippetAnchor = anchors.find((anchor) =>
    hasClass(anchor.attributes.class, "result__snippet"),
  );

  return snippetAnchor ? normalizeInlineWhitespace(stripHtml(snippetAnchor.innerHtml)) : "";
}

function decodeDuckDuckGoResultUrl(href: string): string {
  const normalizedHref = href.startsWith("//") ? `https:${href}` : href;

  try {
    const url = new URL(normalizedHref);
    const redirectedUrl = url.searchParams.get("uddg");
    return redirectedUrl ? decodeURIComponent(redirectedUrl) : url.toString();
  } catch {
    return "";
  }
}

function parseAnchors(html: string): HtmlAnchor[] {
  const anchors: HtmlAnchor[] = [];
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorPattern.exec(html)) !== null) {
    anchors.push({
      attributes: parseAttributes(match[1]),
      innerHtml: match[2],
    });
  }

  return anchors;
}

function parseAttributes(value: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attributePattern = /([a-zA-Z:-]+)\s*=\s*(["'])(.*?)\2/g;
  let match: RegExpExecArray | null;

  while ((match = attributePattern.exec(value)) !== null) {
    attributes[match[1].toLowerCase()] = decodeHtmlEntities(match[3]);
  }

  return attributes;
}

function hasClass(className: string | undefined, expectedClass: string): boolean {
  return className?.split(/\s+/).includes(expectedClass) ?? false;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
