import { PageTagReader, stripHtml, tagAttributes } from "../htmlText";
import { validateImageUrl } from "@core/media";

import { PictureSources, readImageTag, resolveUrl, tagUrl } from "./imageTag";

const MAX_CAPTION_SOURCE_CHARS = 4000;
const MAX_JSON_LD_BLOCKS = 20;
const MAX_JSON_LD_CHARS = 200_000;
const MAX_JSON_LD_NODES = 5000;
const MAX_JSON_LD_DEPTH = 8;

function keyOf(value: string | undefined, baseUrl: string): string | undefined {
  const resolved = resolveUrl(value, baseUrl);
  const checked = resolved ? validateImageUrl(resolved) : undefined;
  return checked?.ok ? checked.url : undefined;
}

export interface ImageCaptions {
  figure: Map<string, string>;
  jsonLd: Map<string, string>;
}

function figureCaptions(html: string, baseUrl: string, into: Map<string, string>): void {
  if (!/<figcaption/i.test(html)) return;
  const pictures = new PictureSources();
  const reader = new PageTagReader(html);
  let urls: string[] | undefined;
  let caption = "";
  let captionStart = -1;
  while (reader.next()) {
    const { name, closing, start, end } = reader;
    if (name === "figure") {
      if (closing) {
        for (const url of caption ? (urls ?? []) : []) if (!into.has(url)) into.set(url, caption);
        urls = undefined;
      } else {
        urls = [];
        caption = "";
      }
    } else if (!urls) {
      continue;
    } else if (name === "picture" || name === "source") {
      pictures.see(name, closing, () => html.slice(start, end));
    } else if (name === "img" && !closing) {
      const url = keyOf(tagUrl(readImageTag(html.slice(start, end), pictures.current)), baseUrl);
      if (url) urls.push(url);
    } else if (name === "figcaption") {
      if (closing) {
        if (captionStart >= 0 && !caption) {
          const text = stripHtml(
            html.slice(captionStart, Math.min(start, captionStart + MAX_CAPTION_SOURCE_CHARS)),
          );
          caption = text.replace(/\s+/g, " ").trim();
        }
        captionStart = -1;
      } else {
        captionStart = end;
      }
    }
  }
}

function collectImageObjects(
  value: unknown,
  baseUrl: string,
  into: Map<string, string>,
  budget: { nodes: number },
  depth = 0,
): void {
  if (depth > MAX_JSON_LD_DEPTH || budget.nodes <= 0 || typeof value !== "object" || !value) return;
  budget.nodes -= 1;
  if (Array.isArray(value)) {
    for (const item of value) collectImageObjects(item, baseUrl, into, budget, depth + 1);
    return;
  }
  const node = value as Record<string, unknown>;
  const type = node["@type"];
  const isImage = type === "ImageObject" || (Array.isArray(type) && type.includes("ImageObject"));
  if (isImage) {
    const address = [node.contentUrl, node.url].find(
      (entry): entry is string => typeof entry === "string",
    );
    const text = [node.caption, node.description].find(
      (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
    );
    const url = keyOf(address, baseUrl);
    if (url && text && !into.has(url)) into.set(url, text);
  }
  for (const child of Object.values(node)) {
    collectImageObjects(child, baseUrl, into, budget, depth + 1);
  }
}

function jsonLdCaptions(html: string, baseUrl: string, into: Map<string, string>): void {
  if (!/ld\+json/i.test(html)) return;
  const reader = new PageTagReader(html);
  const budget = { nodes: MAX_JSON_LD_NODES };
  let blocks = 0;
  while (blocks < MAX_JSON_LD_BLOCKS && reader.next()) {
    if (!reader.unseen) continue;
    const token = html.slice(reader.start, reader.end);
    if (!/^<script\b/i.test(token)) continue;
    const open = token.indexOf(">");
    const isLd = [...tagAttributes(token.slice(0, open + 1))].some(
      ([name, value]) => name === "type" && /^application\/ld\+json\b/i.test(value.trim()),
    );
    if (!isLd) continue;
    blocks += 1;
    const body = token.slice(open + 1).replace(/<\/script\s*>$/i, "");
    if (body.length > MAX_JSON_LD_CHARS) continue;
    try {
      collectImageObjects(JSON.parse(body), baseUrl, into, budget);
    } catch {
      continue;
    }
  }
}

/** Finds the figure captions and the structured-data descriptions that belong to image addresses. */
export function collectImageCaptions(html: string, baseUrl: string): ImageCaptions {
  const captions: ImageCaptions = { figure: new Map(), jsonLd: new Map() };
  figureCaptions(html, baseUrl, captions.figure);
  jsonLdCaptions(html, baseUrl, captions.jsonLd);
  return captions;
}
