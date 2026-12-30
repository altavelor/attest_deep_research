import {
  clampText,
  describeImage,
  hasDisplayableDimensions,
  ImageCandidate,
  imageFormatFromPath,
  MAX_PAGE_IMAGE_TAGS,
  validateImageUrl,
} from "@core/media";

import { collectImageCaptions } from "./imageCaptions";
import type { PageImageTag } from "./imageAnchors";
import { contextAround } from "./imageContext";
import { readAllImageTags, resolveUrl, tagUrl } from "./imageTag";

const META_TAG = /<meta\b[^>]*>/gi;
const TITLE_TAG = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i;
const LINK_CANONICAL = /<link\b[^>]*rel=["']?canonical["']?[^>]*>/i;

export interface PageImageExtractionInput {
  html: string;

  baseUrl: string;

  positioned?: ReadonlyArray<{ tag: PageImageTag; offset: number }>;

  text?: string;
}

/**
 * Collects the images a page references with the page as attribution, each with a description and,
 * when it sat in the readable text, its position there. Page images are references, never licensed
 * content, so no licence metadata is attached.
 */
export function extractPageImages(input: PageImageExtractionInput): ImageCandidate[] {
  const pageTitle = clampText(decodeEntities(TITLE_TAG.exec(input.html)?.[1] ?? ""), 200);
  const canonical = resolveUrl(
    attribute(LINK_CANONICAL.exec(input.html)?.[0] ?? "", "href"),
    input.baseUrl,
  );
  const sourceUrl = canonical ?? input.baseUrl;
  const sourceLabel = pageTitle ?? hostOf(sourceUrl) ?? sourceUrl;
  const captions = collectImageCaptions(input.html, input.baseUrl);

  const byUrl = new Map<string, ImageCandidate>();

  const push = (
    rawUrl: string | undefined,
    tag: PageImageTag,
    positioned?: { offset: number },
  ): void => {
    const resolved = resolveUrl(rawUrl, input.baseUrl);
    if (!resolved) return;
    const checked = validateImageUrl(resolved);
    if (!checked.ok) return;
    const existing = byUrl.get(checked.url);
    if (existing && (existing.position || !positioned)) return;
    if (!hasDisplayableDimensions(tag.width, tag.height)) return;
    const context =
      positioned && input.text !== undefined ? contextAround(input.text, positioned.offset) : {};
    const description = describeImage({
      alt: tag.alt,
      caption: captions.figure.get(checked.url),
      title: tag.title,
      ariaLabel: tag.ariaLabel,
      jsonLd: captions.jsonLd.get(checked.url),
      ...context,
      pageTitle,
    });
    const placed = {
      ...(description
        ? { description: description.text, descriptionSource: description.source }
        : {}),
      ...(positioned ? { position: { kind: "offset" as const, at: positioned.offset } } : {}),
    };
    if (existing) {
      Object.assign(existing, placed);
      return;
    }
    const candidate: ImageCandidate = {
      id: `page:${checked.url}`,
      origin: "page",
      ...(imageFormatFromPath(checked.url) ? { format: imageFormatFromPath(checked.url)! } : {}),
      fullUrl: checked.url,
      alt: clampText(tag.alt, 300) ?? pageTitle ?? "Image from the referenced page",
      ...(pageTitle ? { caption: pageTitle } : {}),
      sourceUrl,
      sourceLabel,
      ...(tag.width ? { width: tag.width } : {}),
      ...(tag.height ? { height: tag.height } : {}),
      ...placed,
    };
    byUrl.set(checked.url, candidate);
  };

  let metas = 0;
  for (const [token] of input.html.matchAll(META_TAG)) {
    const key = (attribute(token, "property") ?? attribute(token, "name") ?? "").toLowerCase();
    if (key !== "og:image" && key !== "og:image:secure_url" && key !== "twitter:image") continue;
    if (metas >= MAX_PAGE_IMAGE_TAGS) break;
    metas += 1;
    push(attribute(token, "content"), { alt: pageTitle });
  }

  const limit = input.text?.length;
  for (const { tag, offset } of input.positioned ?? []) {
    if (limit !== undefined && offset > limit) continue;
    push(tagUrl(tag), tag, { offset });
  }

  for (const tag of readAllImageTags(input.html)) push(tagUrl(tag), tag);

  return [...byUrl.values()];
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  const raw = match?.[2] ?? match?.[3] ?? match?.[4];
  return raw ? decodeEntities(raw).trim() : undefined;
}

function hostOf(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (match, code: string) =>
      codePointOrEntity(match, Number.parseInt(code, 16)),
    )
    .replace(/&#(\d+);/g, (match, code: string) =>
      codePointOrEntity(match, Number.parseInt(code, 10)),
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]*>/g, " ");
}

/** Keeps an out-of-range or surrogate numeric entity verbatim instead of throwing. */
function codePointOrEntity(entity: string, codePoint: number): string {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return entity;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return entity;
  return String.fromCodePoint(codePoint);
}
