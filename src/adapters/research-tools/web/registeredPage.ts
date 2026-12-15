import { linkChatWebPageRead } from "@adapters/chat-web";
import {
  describeUnsafeWebUrl,
  validatePublicWebUrl,
  type EvidenceRegistry,
  type RegisteredWebResult,
  type WebHandleEntry,
} from "@application/sources";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import { hostAllowed } from "@core/web";
import {
  restrictedPageFailure,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";

export interface PageImageRegistrar {
  register(candidates: readonly ImageCandidate[]): ReadonlyArray<{ handle: string }>;
}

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

/** Keeps the images of a page for the answer and returns their handles. */
export function registerPageImages(
  artifacts: PageImageRegistrar | undefined,
  images: readonly ImageCandidate[] | undefined,
): { imageIds?: string[] } {
  const imageIds =
    artifacts && Array.isArray(images)
      ? artifacts.register(images).map((entry) => entry.handle)
      : [];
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
