import { linkChatWebPageRead } from "@adapters/chat-web";
import {
  describeUnsafeWebUrl,
  validatePublicWebUrl,
  type EvidenceRegistry,
  type RegisteredWebResult,
  type WebHandleEntry,
} from "@application/sources";
import { ToolExecution, toolFailure } from "@core/agent";
import { MAX_IMAGE_MENTIONS, type ImageCandidate, type ImageMention } from "@core/media";
import { hostAllowed } from "@core/web";
import type { AnswerArtifactRegistry } from "../media/AnswerArtifactRegistry";
import { mentionImages } from "../media/mentionImages";
import {
  restrictedPageFailure,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";

export type PageImageRegistrar = Pick<AnswerArtifactRegistry, "register">;

export function webPageCapacityFailure() {
  return toolFailure(
    "web-result-capacity",
    "Too many web results registered for this answer. Results returned by earlier searches remain usable and citable — synthesize the answer from the evidence you already have instead of fetching more pages.",
  );
}

/** Registers a page the model names by its address, refusing an address that is not public. */
export function registerRequestedPage(
  evidence: EvidenceRegistry,
  url: string,
  callId: string,
): ToolExecution<RegisteredWebResult> {
  const safeUrl = validatePublicWebUrl(url);
  if (!safeUrl.ok) return toolFailure("unsafe-web-url", describeUnsafeWebUrl(safeUrl.reason));
  try {
    const value = evidence.registerWebResult(
      { url: safeUrl.url, title: "", snippet: "", rank: 1 },
      { callId, query: safeUrl.url, fetch: true },
    );
    return { ok: true, value };
  } catch {
    return webPageCapacityFailure();
  }
}

/** Puts the images with a position or description first and keeps the first eight. */
function leadingImages(images: readonly ImageCandidate[]): ImageCandidate[] {
  const described = (image: ImageCandidate) => (image.position || image.description ? 0 : 1);
  return [...images].sort((a, b) => described(a) - described(b)).slice(0, MAX_IMAGE_MENTIONS);
}

/**
 * Keeps up to eight images of a page for the answer, those with a position or description first,
 * and returns their handles. The full list stays in the stored record.
 */
export function registerPageImages(
  artifacts: PageImageRegistrar | undefined,
  images: readonly ImageCandidate[] | undefined,
): { imageIds?: string[] } {
  const chosen = Array.isArray(images) ? leadingImages(images) : [];
  const imageIds = artifacts ? artifacts.register(chosen).map((entry) => entry.handle) : [];
  return imageIds.length > 0 ? { imageIds } : {};
}

/**
 * Opens a search result after the checks every page passes, holding one of the run's page slots.
 * The signal given to `open` also aborts when the page is removed from the chat.
 */
export async function withRegisteredPage<T>(
  deps: RegisteredPageDeps,
  resultId: string,
  signal: AbortSignal | undefined,
  open: (
    page: Readonly<WebHandleEntry>,
    signal: AbortSignal | undefined,
  ) => Promise<ToolExecution<T>>,
): Promise<ToolExecution<T>> {
  if (signal?.aborted) {
    return webPageCancelledFailure();
  }
  const registered = deps.evidence.resolveWebResult(resultId);
  if (!registered) {
    return toolFailure("unknown-web-result", "The web result is not registered for this answer.");
  }
  const safeUrl = validatePublicWebUrl(registered.canonicalUrl);
  if (!safeUrl.ok) {
    return toolFailure("unsafe-web-url", "The registered web URL is not allowed.");
  }
  if (!hostAllowed(safeUrl.url, deps.pageHosts ?? [])) return restrictedPageFailure();

  const release = deps.evidence.reserveWebPage?.(resultId);
  if (release === null) return webPageCapacityFailure();
  const { webPages } = deps;
  const linked = webPages && linkChatWebPageRead(webPages, registered.evidenceId, signal);

  try {
    return await open(registered, linked?.signal ?? signal);
  } finally {
    linked?.dispose();
    release?.();
  }
}

/**
 * Registers up to eight images of a page once each: the described ones first, listed with their
 * descriptions, then the positioned or leading rest. `imageIds` holds the handles of both.
 */
export function registerFetchedPageImages(
  artifacts: PageImageRegistrar | undefined,
  images: readonly ImageCandidate[] | undefined,
): { imageIds?: string[]; images?: ImageMention[] } {
  if (!artifacts || !Array.isArray(images)) return {};
  const mentions = mentionImages(artifacts, images, undefined);
  const imageIds = mentions.map((mention) => mention.imageId);
  for (const candidate of leadingImages(images)) {
    if (imageIds.length >= MAX_IMAGE_MENTIONS) break;
    for (const { handle } of artifacts.register([candidate])) {
      if (!imageIds.includes(handle)) imageIds.push(handle);
    }
  }
  return {
    ...(imageIds.length > 0 ? { imageIds } : {}),
    ...(mentions.length > 0 ? { images: mentions } : {}),
  };
}
