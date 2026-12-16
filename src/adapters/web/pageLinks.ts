import { validatePublicWebUrl } from "@application/sources";
import { MAX_PAGE_LINKS, type PageLink } from "@core/web";
import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, PageTagReader, tagAttributes, VOID_TAG } from "./htmlText";
import { OpenTags } from "./openTags";
import { isHiddenTag } from "./pageElements";

/** Tells whether a tag hides its links; an inactive tab panel and `aria-hidden` alone do not. */
function hidesLinks(token: string): boolean {
  if (!isHiddenTag(token)) return false;
  const attributes = new Map(tagAttributes(token));
  if (attributes.get("role")?.trim().toLowerCase() === "tabpanel") return false;
  attributes.delete("aria-hidden");
  return isHiddenTag(
    `<x ${[...attributes].map(([name, value]) => `${name}="${value.replace(/"/g, "&quot;")}"`).join(" ")}>`,
  );
}

const PERIPHERAL = new Set(["nav", "header", "footer", "aside"]);
const MAX_LABEL_SOURCE_CHARS = 2_000;
const MAX_LABEL_CHARS = 120;
const MAX_URL_CHARS = 512;
const MAX_TOTAL_CHARS = 48_000;
const MAX_SCANNED_ANCHORS = 20_000;

interface FoundAnchor {
  attributes: Map<string, string>;
  text: string[];
  textChars: number;
  peripheral: boolean;
}

interface Scope {
  hidden: boolean;
  peripheral: boolean;
}

function resolvedLink(href: string, baseUrl: string): string | undefined {
  if (!href || href.startsWith("#")) return undefined;
  try {
    const safe = validatePublicWebUrl(new URL(href, baseUrl).toString());
    return safe.ok && safe.url.length <= MAX_URL_CHARS ? safe.url : undefined;
  } catch {
    return undefined;
  }
}

function attribute(attributes: ReadonlyMap<string, string>, name: string): string {
  return decodeHtmlEntities(attributes.get(name) ?? "").trim();
}

/** Walks the markup once and returns its visible anchors and the first base address it declares. */
function scanAnchors(html: string) {
  const reader = new PageTagReader(html);
  const open = new OpenTags<Scope>();
  const anchors: FoundAnchor[] = [];
  let base = "";
  let hidden = 0;
  let peripheral = 0;
  let anchor: FoundAnchor | undefined;
  let cursor = 0;
  const leave = (scope: Scope) => {
    hidden -= Number(scope.hidden);
    peripheral -= Number(scope.peripheral);
  };
  const addText = (to: number) => {
    if (!anchor || hidden > 0 || anchor.textChars >= MAX_LABEL_SOURCE_CHARS) return;
    const text = html.slice(cursor, Math.min(to, cursor + MAX_LABEL_SOURCE_CHARS));
    anchor.text.push(text);
    anchor.textChars += text.length + 1;
  };

  while (reader.next()) {
    const { start, end, name, closing, unseen } = reader;
    addText(start);
    cursor = end;
    if (unseen || !name) continue;
    if (name === "a") anchor = undefined;
    if (closing) {
      open.close(name, leave);
      continue;
    }
    const token = html.slice(start, end);
    if (name === "base" && !base) {
      base = attribute(new Map(tagAttributes(token)), "href");
    }
    if (VOID_TAG.has(name)) continue;
    const scope = {
      hidden: reader.hasAttributes && hidesLinks(token),
      peripheral: PERIPHERAL.has(name),
    };
    if (scope.hidden || scope.peripheral) {
      hidden += Number(scope.hidden);
      peripheral += Number(scope.peripheral);
      open.add(name, scope);
    } else {
      open.add(name);
    }
    if (name === "a" && hidden === 0 && reader.hasAttributes) {
      const attributes = new Map(tagAttributes(token));
      if (!attributes.has("href")) continue;
      if (anchors.length === MAX_SCANNED_ANCHORS) break;
      anchor = { attributes, text: [], textChars: 0, peripheral: peripheral > 0 };
      anchors.push(anchor);
    }
  }
  addText(html.length);
  return { anchors, base };
}

function baseAddress(declared: string, pageUrl: string): string {
  if (!declared || declared.length > MAX_URL_CHARS) return pageUrl;
  try {
    const base = new URL(declared, pageUrl).toString();
    return base.length > MAX_URL_CHARS ? pageUrl : base;
  } catch {
    return pageUrl;
  }
}

/**
 * Collects the public addresses the visible links of a page point to, each once, those outside
 * navigation first. They are kept beside the page text and never written into it.
 */
export function extractPageLinks(html: string, pageUrl: string): PageLink[] {
  if (!/<a(?![\w-])/i.test(html)) return [];
  const { anchors, base } = scanAnchors(html);
  const baseUrl = baseAddress(base, pageUrl);
  const self = resolvedLink(pageUrl, pageUrl);
  const content = new Map<string, PageLink>();
  const peripheral = new Map<string, PageLink>();
  for (const anchor of anchors) {
    const url = resolvedLink(attribute(anchor.attributes, "href"), baseUrl);
    if (!url || url === self || content.has(url)) continue;
    const target = anchor.peripheral ? peripheral : content;
    if (target.has(url) || target.size === MAX_PAGE_LINKS) continue;
    const label =
      normalizeInlineWhitespace(decodeHtmlEntities(anchor.text.join(" "))) ||
      normalizeInlineWhitespace(
        attribute(anchor.attributes, "aria-label") || attribute(anchor.attributes, "title"),
      );
    if (!label) continue;
    target.set(url, { text: label.slice(0, MAX_LABEL_CHARS), url });
  }

  const links: PageLink[] = [];
  let chars = 0;
  for (const link of new Map([...content, ...peripheral]).values()) {
    chars += link.text.length + link.url.length;
    if (links.length === MAX_PAGE_LINKS || chars > MAX_TOTAL_CHARS) break;
    links.push(link);
  }
  return links;
}
