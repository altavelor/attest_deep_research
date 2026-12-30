import type { FigureRegistry, PdfPageSource } from "@application/ports";
import type { FigureRequest } from "@core/research/deepResearch";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import {
  AnswerArtifact,
  AnswerImage,
  ARTIFACT_LIMITS,
  ATTACHMENT_SOURCE_URL,
  ImageCandidate,
  isAnswerArtifact,
  isChatImageId,
  isPublicHttpsUrl,
  isSafeVaultImagePath,
  mentionableSource,
  pageCandidateId,
  pageRenderLocator,
  toAnswerImage,
  webPageCandidateId,
} from "@core/media";

const MAX_CANDIDATES = 60;
const MAX_ARTIFACTS = 6;

export interface RegisteredImageCandidate {
  handle: string;
  candidate: ImageCandidate;
}

export class AnswerArtifactRegistry implements FigureRegistry {
  private readonly candidates = new Map<string, ImageCandidate>();
  private readonly handleByCandidateId = new Map<string, string>();
  private readonly pinned = new Set<string>();
  private readonly settled = new Map<string, string>();
  private readonly artifacts: AnswerArtifact[] = [];
  private nextHandle = 1;

  /**
   * Registers candidates and returns their per-run handles, deduplicated. When the registry is
   * full, the least recently returned handle that no gallery or figure uses is dropped.
   */
  register(candidates: readonly ImageCandidate[]): RegisteredImageCandidate[] {
    const registered: RegisteredImageCandidate[] = [];
    for (const candidate of candidates) {
      const existing = this.handleByCandidateId.get(candidate.id);
      if (existing) {
        registered.push({ handle: existing, candidate: this.touch(existing) });
        continue;
      }
      if (!toAnswerImage(candidate)) continue;
      if (this.candidates.size >= MAX_CANDIDATES && !this.evictOldest()) break;
      const handle = `img_${this.nextHandle}`;
      this.nextHandle += 1;
      this.candidates.set(handle, candidate);
      this.handleByCandidateId.set(candidate.id, handle);
      registered.push({ handle, candidate });
    }
    return registered;
  }

  /**
   * Registers a rendered page of a vault PDF as an image and returns its handle, or an empty
   * string when the path or page is not one an answer may show or the registry is full of pinned
   * handles. A page of a file that changed since it was registered gets a new handle; the old one
   * keeps the content it was registered at.
   */
  registerPage(
    source: { documentPath: string; contentHash?: string },
    page: number,
    label: string,
  ): string {
    const { documentPath, contentHash } = source;
    if (!Number.isInteger(page) || page < 1 || !isSafeVaultImagePath(documentPath)) return "";
    const locator = pageRenderLocator(page);
    const candidate: ImageCandidate = {
      id: pageCandidateId(documentPath, page),
      origin: "document",
      vaultSource: { documentPath, locator, ...(contentHash ? { contentHash } : {}) },
      alt: `Page ${page} of ${label}`,
      description: `Page ${page}`,
      descriptionSource: "context",
      sourceUrl: documentPath,
      sourceLabel: label,
    };
    if (!mentionableSource(candidate)) return "";
    const known = this.handleByCandidateId.get(candidate.id);
    if (known && this.candidates.get(known)?.vaultSource?.contentHash !== contentHash) {
      this.handleByCandidateId.delete(candidate.id);
    }
    return this.register([candidate])[0]?.handle ?? "";
  }

  /**
   * Registers a rendered page of a web PDF as an image and returns its handle, or an empty string
   * when the address is not public HTTPS, the page number is invalid or the registry is full of
   * pinned handles. A page of a file whose length changed gets a new handle.
   */
  registerWebPage(source: { url: string; fileBytes: number; title: string }, page: number): string {
    const { url, fileBytes, title } = source;
    const label = title.trim() || url;
    const candidate: ImageCandidate = {
      id: webPageCandidateId(url, page),
      origin: "page",
      pageRender: { url, fileBytes, page },
      alt: `Page ${page} of ${label}`,
      description: `Page ${page}`,
      descriptionSource: "context",
      sourceUrl: url,
      sourceLabel: label,
    };
    if (!isPublicHttpsUrl(url) || !mentionableSource(candidate)) return "";
    const known = this.handleByCandidateId.get(candidate.id);
    if (known && this.candidates.get(known)?.pageRender?.fileBytes !== fileBytes) {
      this.handleByCandidateId.delete(candidate.id);
    }
    return this.register([candidate])[0]?.handle ?? "";
  }

  /**
   * Registers a picture the user attached, read from the chat's storage. Its handle is kept for
   * the whole run, so later search results cannot push it out.
   */
  registerAttachment(attachment: ChatAttachment): string {
    const label = attachment.name ?? "Attached image";
    const handle = this.register([
      {
        id: `attachment:${attachment.chatImage}`,
        origin: "attachment",
        chatImage: attachment.chatImage,
        width: attachment.width,
        height: attachment.height,
        alt: label,
        description: "Image attached by the user",
        descriptionSource: "context",
        sourceUrl: ATTACHMENT_SOURCE_URL,
        sourceLabel: label,
      },
    ])[0]?.handle;
    if (handle) this.pin(handle);
    return handle ?? "";
  }

  pageRenderCandidate(handle: string): { source: PdfPageSource; page: number } | undefined {
    const render = this.candidates.get(handle)?.pageRender;
    return render
      ? { source: { kind: "web", url: render.url, fileBytes: render.fileBytes }, page: render.page }
      : undefined;
  }

  /** Records the stored picture of a web page handle; `figure` places the page only after this. */
  settle(handle: string, chatImage: string): void {
    if (this.candidates.get(handle)?.pageRender && isChatImageId(chatImage)) {
      this.settled.set(handle, chatImage);
    }
  }

  handleFor(candidateId: string): string | undefined {
    return this.handleByCandidateId.get(candidateId);
  }

  resolve(handle: string): ImageCandidate | undefined {
    return this.candidates.get(handle);
  }

  /** Keeps a handle for the rest of the run because an answer artifact shows its image. */
  pin(handle: string): void {
    if (this.candidates.has(handle)) this.pinned.add(handle);
  }

  private touch(handle: string): ImageCandidate {
    const candidate = this.candidates.get(handle)!;
    this.candidates.delete(handle);
    this.candidates.set(handle, candidate);
    return candidate;
  }

  private evictOldest(): boolean {
    for (const [handle, candidate] of this.candidates) {
      if (this.pinned.has(handle)) continue;
      this.candidates.delete(handle);
      this.settled.delete(handle);
      if (this.handleByCandidateId.get(candidate.id) === handle) {
        this.handleByCandidateId.delete(candidate.id);
      }
      return true;
    }
    return false;
  }

  /** Builds the picture a figure fence places from a handle, with the writer's caption and crop. */
  figure(request: FigureRequest): AnswerImage | undefined {
    const candidate = this.candidates.get(request.imageId);
    const image = candidate && toAnswerImage(candidate);
    if (!image) return undefined;
    const chatImage = candidate.pageRender ? this.settled.get(request.imageId) : undefined;
    if (candidate.pageRender && !chatImage) return undefined;
    this.pin(request.imageId);
    return {
      ...image,
      ...(chatImage ? { chatImage } : {}),
      ...(request.caption ? { caption: request.caption } : {}),
      ...(request.crop ? { crop: request.crop } : {}),
    };
  }

  hasCandidates(): boolean {
    return this.candidates.size > 0;
  }

  /** Adds an artifact, ignoring anything that fails the DTO contract. */
  add(artifact: AnswerArtifact): boolean {
    if (this.artifacts.length >= MAX_ARTIFACTS) return false;
    if (!isAnswerArtifact(artifact)) return false;
    this.artifacts.push(artifact);
    return true;
  }

  nextArtifactId(prefix: string): string {
    return `${prefix}_${this.artifacts.length + 1}`;
  }

  snapshot(): AnswerArtifact[] | undefined {
    return this.artifacts.length > 0
      ? this.artifacts.map((artifact) => ({ ...artifact }))
      : undefined;
  }
}

export const GALLERY_LIMITS = {
  maxImages: ARTIFACT_LIMITS.galleryImages,
} as const;
