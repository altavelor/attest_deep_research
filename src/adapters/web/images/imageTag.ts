import { MAX_PAGE_IMAGE_TAGS } from "@core/media";

import { decodeHtmlEntities, PageTagReader, tagAttributes } from "../htmlText";
import type { PageImageTag } from "./imageAnchors";

function readAttributes(token: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [name, raw] of tagAttributes(token)) {
    const value = decodeHtmlEntities(raw).trim();
    if (value && !attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

function numeric(value: string | undefined): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Remembers the first source set of the picture being read, so an image inside it can use it. */
export class PictureSources {
  private open = false;
  private srcset?: string;

  see(name: string, closing: boolean, token: () => string): void {
    if (name === "picture") {
      this.open = !closing;
      this.srcset = undefined;
    } else if (name === "source" && this.open && !closing && this.srcset === undefined) {
      const attributes = readAttributes(token());
      this.srcset = attributes.get("data-srcset") ?? attributes.get("srcset");
    }
  }

  get current(): string | undefined {
    return this.open ? this.srcset : undefined;
  }
}

/** Reads the attributes of one image tag, preferring the lazy-loading ones over a placeholder. */
export function readImageTag(token: string, pictureSrcset?: string): PageImageTag {
  const attributes = readAttributes(token);
  const src = [attributes.get("data-src"), attributes.get("src")].find(
    (value) => value !== undefined && !/^data:/i.test(value),
  );
  const srcset = attributes.get("data-srcset") ?? attributes.get("srcset");
  const width = numeric(attributes.get("width"));
  const height = numeric(attributes.get("height"));
  const alt = attributes.get("alt");
  const title = attributes.get("title");
  const ariaLabel = attributes.get("aria-label");
  return {
    ...(src ? { src } : {}),
    ...(srcset ? { srcset } : !src && pictureSrcset ? { srcset: pictureSrcset } : {}),
    ...(alt ? { alt } : {}),
    ...(title ? { title } : {}),
    ...(ariaLabel ? { ariaLabel } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  };
}

/** Reads every image tag of a page in order, up to the scanning limit. */
export function readAllImageTags(html: string): PageImageTag[] {
  const tags: PageImageTag[] = [];
  if (!/<img/i.test(html)) return tags;
  const pictures = new PictureSources();
  const reader = new PageTagReader(html);
  while (tags.length < MAX_PAGE_IMAGE_TAGS && reader.next()) {
    const { name, closing, start, end, hasAttributes } = reader;
    if (name === "picture" || name === "source") {
      pictures.see(name, closing, () => html.slice(start, end));
    } else if (name === "img" && !closing && hasAttributes) {
      tags.push(readImageTag(html.slice(start, end), pictures.current));
    }
  }
  return tags;
}

export function firstSrcSetUrl(value: string | undefined): string | undefined {
  return value?.split(",")[0]?.trim().split(/\s+/)[0];
}

/** Gives the address an image tag points at, the source or the first entry of its source set. */
export function tagUrl(tag: PageImageTag): string | undefined {
  return tag.src ?? firstSrcSetUrl(tag.srcset);
}

/** Resolves a reference against the page address, or returns undefined when it is not an address. */
export function resolveUrl(value: string | undefined, baseUrl: string): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return undefined;
  }
}
