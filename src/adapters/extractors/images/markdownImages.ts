import {
  describeImage,
  IMAGE_EXTRACTION_LIMITS,
  imageFormatFromPath,
  isJunkAlt,
  isSafeVaultImagePath,
} from "@core/media";
import { readInputText } from "../common";
import { markdownImageNeighbours, newContextBudget } from "./markdownImageContext";
import type {
  DocumentImageExtractor,
  DocumentImageInput,
  DocumentImageRef,
  LinkedPathResolver,
} from "./types";

const WIKI_EMBED = /!\[\[([^\]|\n]{1,1024}?)(?:\|([^\]\n]{0,1000}))?\]\]/g;
const MARKDOWN_IMAGE =
  /!\[([^\]\n]{0,1000})\]\(\s{0,16}<?([^\s)>]{1,1024})>?(?:\s{1,16}"[^"\n]{0,1000}")?\s{0,16}\)/g;

export interface MarkdownImageOptions {
  documentPath?: string;
  resolveLinkedPath?: LinkedPathResolver;
}

export class MarkdownImageExtractor implements DocumentImageExtractor {
  supports(path: string): boolean {
    return /\.(md|markdown)$/i.test(path);
  }

  extract(input: DocumentImageInput): DocumentImageRef[] {
    if (!this.supports(input.path)) return [];
    return extractMarkdownImageRefs(readInputText(input.data), {
      documentPath: input.path,
      ...(input.resolveLinkedPath ? { resolveLinkedPath: input.resolveLinkedPath } : {}),
    });
  }
}

/** Plain text carries no image references; kept explicit so the format is covered. */
export class TextImageExtractor implements DocumentImageExtractor {
  supports(path: string): boolean {
    return /\.txt$/i.test(path);
  }

  extract(): DocumentImageRef[] {
    return [];
  }
}

/**
 * Pure scan over Markdown source; exported for tests and the index manifest.
 * Link targets are resolved through the host resolver when one is supplied, and
 * otherwise relative to the folder of the containing document.
 */
export function extractMarkdownImageRefs(
  source: string,
  options: MarkdownImageOptions = {},
): DocumentImageRef[] {
  const refs: DocumentImageRef[] = [];
  const seen = new Set<string>();
  const documentPath = options.documentPath ?? "";
  const budget = newContextBudget();

  const push = (match: RegExpMatchArray, wikiEmbed: boolean): void => {
    const rawTarget = (wikiEmbed ? match[1] : match[2]) ?? "";
    const alt = wikiEmbed ? match[2] : match[1];
    const at = match.index ?? 0;
    const target = decodeTarget(rawTarget);
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return;
    const cleaned = target.split(/[?#]/)[0]?.trim() ?? "";
    if (!cleaned) return;
    const format = imageFormatFromPath(cleaned);
    if (!format) return;

    const linkedPath =
      options.resolveLinkedPath?.(cleaned, documentPath) ??
      resolveAgainstDocument(cleaned, documentPath, wikiEmbed);
    if (!linkedPath || !isSafeVaultImagePath(linkedPath)) return;
    if (seen.has(linkedPath)) return;
    seen.add(linkedPath);
    const needsContext = !alt?.trim() || isJunkAlt(alt);
    const description = describeImage({
      ...(alt ? { alt } : {}),
      ...(needsContext ? markdownImageNeighbours(source, at, at + match[0].length, budget) : {}),
    });
    refs.push({
      locator: `link:${linkedPath}`,
      format,
      linkedPath,
      ...(alt?.trim() ? { alt: alt.trim().slice(0, 300) } : {}),
      ...(description
        ? { description: description.text, descriptionSource: description.source }
        : {}),
      position: { kind: "offset", at },
    });
  };

  const wiki = source.matchAll(WIKI_EMBED);
  const links = source.matchAll(MARKDOWN_IMAGE);
  let nextWiki = wiki.next();
  let nextLink = links.next();
  while (refs.length < IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument) {
    if (
      !nextWiki.done &&
      (nextLink.done || (nextWiki.value.index ?? 0) <= (nextLink.value.index ?? 0))
    ) {
      push(nextWiki.value, true);
      nextWiki = wiki.next();
    } else if (!nextLink.done) {
      push(nextLink.value, false);
      nextLink = links.next();
    } else {
      break;
    }
  }
  return refs;
}

/**
 * Markdown links are relative to the document, as in CommonMark. A wiki embed
 * without a folder is a vault-wide short link, so it is kept verbatim for the
 * host resolver to interpret; one with a folder is vault-root-relative.
 */
function resolveAgainstDocument(
  target: string,
  documentPath: string,
  wikiEmbed: boolean,
): string | undefined {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  if (wikiEmbed) return target.replace(/^\.\//, "");
  const directory = documentPath.split("/").slice(0, -1);
  const segments = [...directory, ...target.split("/")];
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) return undefined;
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }
  return resolved.join("/");
}

function decodeTarget(value: string): string {
  const trimmed = value.trim();
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}
