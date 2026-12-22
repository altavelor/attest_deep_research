import { TFile } from "obsidian";

import { documentImageCandidates, extractDocumentImages } from "@adapters/extractors";
import type { DocumentImageRef, LinkedPathResolver } from "@adapters/extractors";
import { hashFileData } from "@adapters/indexing";
import { createImageSearchSources, StaticImageSearchRegistry } from "@adapters/web";
import { obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import type {
  ContextFileProvider,
  DocumentImageManifestEntry,
  DocumentImageManifestReader,
  DocumentImageLookup,
  DocumentImageResolver,
  ImageSearchRegistry,
  PageRenderer,
  ResolvedDocumentImage,
} from "@application/ports";
import { isAttachedFilePath } from "@core/chat/attachedFile";
import type { EligibleImageFormat, ImageCandidate } from "@core/media";
import {
  ELIGIBLE_IMAGE_FORMATS,
  isSafeVaultImagePath,
  parsePageRenderLocator,
  vaultFileFingerprint,
} from "@core/media";
import type { CompositionContext } from "./CompositionContext";

/** Reads a document a chat keeps, by its stored-file path. */
export type AttachedDocuments = Pick<ContextFileProvider, "readFile">;

/** Undefined when the user enabled no image resource. */
export function createImageSearchRegistry(
  ctx: CompositionContext,
): ImageSearchRegistry | undefined {
  const sources = createImageSearchSources(ctx.getSettings().webSources, {
    fetch: obsidianRequestFetch,
  });
  return sources.length > 0 ? new StaticImageSearchRegistry(sources) : undefined;
}

/**
 * Looks up the images of one indexed document from the rebuilt index manifest, so the vault tools
 * can list those beside the text they return. A document the manifest does not know, an unsafe
 * path or an unreadable manifest yield no candidates.
 */
export function createDocumentImageLookup(
  ctx: CompositionContext,
  indexImages: DocumentImageManifestReader,
): DocumentImageLookup {
  return async (documentPath) => {
    if (!isSafeVaultImagePath(documentPath)) return [];
    let entries: DocumentImageManifestEntry[];
    try {
      entries = await indexImages.listDocumentImages(documentPath);
    } catch {
      return [];
    }
    const refs = entries
      .filter((entry) => entry.documentPath === documentPath)
      .flatMap((entry) => toDocumentImageRef(entry) ?? []);
    if (refs.length === 0) return [];
    const contentHash = entries.find((entry) => entry.contentHash)?.contentHash;
    return withLinkedFileFingerprints(
      ctx,
      documentImageCandidates(documentPath, refs, contentHash),
    );
  };
}

/**
 * Lists the images a document read directly references, without the index. A file from disk is
 * not in the vault, so a link in it names no vault image and only its embedded images are listed.
 */
export function createNoteImageExtractor(
  ctx: CompositionContext,
): (path: string, data: ArrayBuffer | string) => ImageCandidate[] {
  return (path, data) =>
    withLinkedFileFingerprints(
      ctx,
      documentImageCandidates(
        path,
        extractDocumentImages({
          path,
          data,
          metadataOnly: true,
          resolveLinkedPath: createLinkedImagePathResolver(ctx),
        }).filter((ref) => !isAttachedFilePath(path) || ref.linkedPath === undefined),
        hashFileData(data),
      ),
    );
}

function toDocumentImageRef(entry: DocumentImageManifestEntry): DocumentImageRef | undefined {
  if (!(ELIGIBLE_IMAGE_FORMATS as readonly string[]).includes(entry.format)) return undefined;
  const linkedPath = entry.locator.startsWith("link:") ? entry.locator.slice(5) : undefined;
  if (linkedPath !== undefined && !isSafeVaultImagePath(linkedPath)) return undefined;
  return {
    locator: entry.locator,
    format: entry.format as EligibleImageFormat,
    ...(linkedPath ? { linkedPath } : {}),
    ...(entry.alt ? { alt: entry.alt } : {}),
    ...(entry.caption ? { caption: entry.caption } : {}),
    ...(entry.width ? { width: entry.width } : {}),
    ...(entry.height ? { height: entry.height } : {}),
    ...(entry.description && entry.descriptionSource
      ? { description: entry.description, descriptionSource: entry.descriptionSource }
      : {}),
    ...(entry.position ? { position: entry.position } : {}),
  };
}

/**
 * Re-reads an embedded image at render time, or draws a PDF page through the page renderer.
 * Missing, moved, or changed documents resolve to undefined so the UI shows the unavailable
 * fallback.
 */
export function createDocumentImageResolver(
  ctx: CompositionContext,
  renderer: PageRenderer | undefined = ctx.pictures?.pages?.renderer,
  attached?: AttachedDocuments,
): DocumentImageResolver {
  return {
    async resolve(documentPath, locator, contentHash): Promise<ResolvedDocumentImage | undefined> {
      const page = parsePageRenderLocator(locator);
      if (page !== undefined) {
        if (!renderer || !isSafeVaultImagePath(documentPath)) return undefined;
        const rendered = await renderer.render(
          { kind: "vault", path: documentPath, ...(contentHash ? { contentHash } : {}) },
          page,
        );
        return rendered.ok ? { format: rendered.format, data: rendered.bytes } : undefined;
      }
      const data = await readDocument(ctx, documentPath, attached);
      if (!data) return undefined;
      if (contentHash && hashFileData(data) !== contentHash) return undefined;
      const match = extractDocumentImages({
        path: documentPath,
        data,
        resolveLinkedPath: createLinkedImagePathResolver(ctx),
      }).find((ref) => ref.locator === locator);
      return match?.data ? { format: match.format, data: match.data } : undefined;
    },
  };
}

/**
 * Stamps linked vault images with a cheap stat fingerprint. Embedded images
 * already carry their document's hash; a linked file is its own asset, so it is
 * fingerprinted separately and verified before it is displayed.
 */
function withLinkedFileFingerprints(
  ctx: CompositionContext,
  candidates: readonly ImageCandidate[],
): ImageCandidate[] {
  return candidates.map((candidate) => {
    const vaultSource = candidate.vaultSource;
    if (!vaultSource || vaultSource.locator !== "file") return candidate;
    const fingerprint = linkedFileFingerprint(ctx, vaultSource.documentPath);
    return fingerprint
      ? { ...candidate, vaultSource: { ...vaultSource, contentHash: fingerprint } }
      : candidate;
  });
}

function linkedFileFingerprint(ctx: CompositionContext, path: string): string | undefined {
  const file = ctx.app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return undefined;
  return vaultFileFingerprint(file.stat.size, file.stat.mtime);
}

/** Resolves Markdown and wiki-embed targets exactly as Obsidian links do. */
export function createLinkedImagePathResolver(ctx: CompositionContext): LinkedPathResolver {
  return (target, fromPath) => ctx.app.metadataCache.getFirstLinkpathDest(target, fromPath)?.path;
}

async function readDocument(
  ctx: CompositionContext,
  path: string,
  attached: AttachedDocuments | undefined,
): Promise<ArrayBuffer | undefined> {
  if (!isSafeVaultImagePath(path)) return undefined;
  if (isAttachedFilePath(path)) {
    const data = await attached?.readFile(path).catch(() => undefined);
    return typeof data === "string" ? undefined : data;
  }
  const file = ctx.app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return undefined;
  try {
    return await ctx.app.vault.readBinary(file);
  } catch {
    return undefined;
  }
}
