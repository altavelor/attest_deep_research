import type {
  ImageNormalizer,
  PageRenderer,
  PdfPageInspector,
  PdfPageSource,
} from "@application/ports";
import { deliverPages, type ImageDeliveryQueue } from "@application/research";
import {
  flagPages,
  isPublicHttpsUrl,
  MAX_LISTED_PAGES,
  MAX_PAGE_HANDLES_PER_RUN,
  MAX_PICTURES_PER_CALL,
  pageCandidateId,
  webPageCandidateId,
  type PageSignReason,
} from "@core/media";
import type { PdfPageInfo } from "@core/chat/chatWebPage";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

/** The pages one run has registered and still counts, and the ones it tried and could not deliver. */
export interface PdfPageRunState {
  registered: Set<string>;
  failed: Set<string>;
}

export interface PdfPageDeliveryDeps {
  renderer: PageRenderer;
  artifacts: AnswerArtifactRegistry;
  run: PdfPageRunState;
  pictures?: { normalizer: ImageNormalizer; queue: ImageDeliveryQueue };
}

export interface PdfPageListingDeps extends PdfPageDeliveryDeps {
  inspector: PdfPageInspector;
}

export interface PdfPageListing {
  pagesNeedingPicture?: Array<{
    imageId: string;
    page: number;
    reasons: PageSignReason[];
    delivered: boolean;
  }>;
  pagesWithoutPicture?: number[];
  omittedPages?: number;
}

interface PageTarget {
  source: PdfPageSource;
  keyOf(page: number): string;
  register(page: number): string;
  isCurrent(handle: string): boolean;
}

type FlaggedPages = ReadonlyArray<{ page: number; reasons: PageSignReason[] }>;

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function omitted(count: number): { omittedPages?: number } {
  return count > 0 ? { omittedPages: count } : {};
}

/**
 * Lists the flagged pages of a document. With pictures available it lists those not yet in view
 * or tried, a few at a time, registers a handle for each and sends the first ones to the model
 * through the delivery queue; otherwise it lists page numbers only. `omittedPages` counts the
 * flagged pages left for a later read.
 */
async function listFlaggedPages(
  deps: PdfPageDeliveryDeps,
  flagged: FlaggedPages,
  target: PageTarget,
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  const { pictures, artifacts, run } = deps;
  if (!pictures) {
    const numbers = flagged.slice(0, MAX_LISTED_PAGES).map(({ page }) => page);
    return numbers.length > 0
      ? { pagesWithoutPicture: numbers, ...omitted(flagged.length - numbers.length) }
      : {};
  }

  const inView = (page: number) => {
    const handle = artifacts.handleFor(target.keyOf(page));
    return (
      handle !== undefined && target.isCurrent(handle) && pictures.queue.view(handle) !== undefined
    );
  };
  const pending = flagged.filter(
    ({ page }) => !run.failed.has(target.keyOf(page)) && !inView(page),
  );
  if (pending.length === 0) return {};
  if (pictures.queue.remaining === 0) return omitted(pending.length);

  const listed: Array<{ page: number; reasons: PageSignReason[]; handle: string }> = [];
  for (const entry of pending) {
    if (listed.length >= MAX_LISTED_PAGES) break;
    const key = target.keyOf(entry.page);
    const crowded =
      run.registered.size >= MAX_PAGE_HANDLES_PER_RUN ||
      run.failed.size >= MAX_PAGE_HANDLES_PER_RUN * 2;
    if (!run.registered.has(key) && crowded) continue;
    const handle = target.register(entry.page);
    if (!handle) continue;
    run.registered.add(key);
    listed.push({ ...entry, handle });
  }
  if (listed.length === 0 || signal?.aborted) return omitted(pending.length);
  const outcomes = await deliverPages(
    {
      renderer: deps.renderer,
      normalizer: pictures.normalizer,
      queue: pictures.queue,
      perCall: MAX_PICTURES_PER_CALL,
      ...(signal ? { signal } : {}),
    },
    target.source,
    listed,
  );
  return {
    pagesNeedingPicture: listed.map(({ handle, page, reasons }, index) => {
      const outcome = outcomes[index];
      const delivered = outcome?.delivered === true;
      if (delivered) artifacts.pin(handle);
      if (outcome?.failed) {
        run.failed.add(target.keyOf(page));
        run.registered.delete(target.keyOf(page));
      }
      return { imageId: handle, page, reasons, delivered };
    }),
    ...omitted(pending.length - listed.length),
  };
}

/**
 * Lists the pages of a vault PDF, up to `lastPage` or all of them, whose signs say they cannot be
 * read as text. A file that cannot be inspected, a cancelled read or a PDF without flagged pages
 * adds nothing.
 */
export async function listPdfPages(
  deps: PdfPageListingDeps,
  path: string,
  lastPage: number | undefined,
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  if (signal?.aborted) return {};
  let inspected: Awaited<ReturnType<PdfPageInspector["inspect"]>>;
  try {
    inspected = await deps.inspector.inspect(path, signal ? { signal } : undefined);
  } catch {
    return {};
  }
  if (!inspected || signal?.aborted) return {};
  const flagged = flagPages(inspected.facts).filter(
    ({ page }) => lastPage === undefined || page <= lastPage,
  );
  const { contentHash } = inspected;
  const hashed = contentHash ? { contentHash } : {};
  return listFlaggedPages(
    deps,
    flagged,
    {
      source: { kind: "vault", path, ...hashed },
      keyOf: (page) => pageCandidateId(path, page),
      register: (page) =>
        deps.artifacts.registerPage({ documentPath: path, ...hashed }, page, fileNameOf(path)),
      isCurrent: (handle) =>
        deps.artifacts.resolve(handle)?.vaultSource?.contentHash === contentHash,
    },
    signal,
  );
}

/**
 * Lists the flagged pages of a web PDF, from the page numbers `first` to `last` or all of them,
 * the way `listPdfPages` does for a vault PDF. A page whose record has no PDF facts adds nothing,
 * and a PDF that is not on public HTTPS gets page numbers only, as no answer may show its pages.
 */
export async function listWebPdfPages(
  deps: PdfPageDeliveryDeps,
  page: { url: string; title: string; pdf?: PdfPageInfo },
  range: { first: number; last: number } | undefined,
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  const { pdf } = page;
  if (!pdf || signal?.aborted) return {};
  const { url, title } = page;
  const { fileBytes } = pdf;
  const usable = isPublicHttpsUrl(url) ? deps : { ...deps, pictures: undefined };
  const flagged = pdf.flagged.filter(
    ({ page: number }) => !range || (number >= range.first && number <= range.last),
  );
  return listFlaggedPages(
    usable,
    flagged,
    {
      source: { kind: "web", url, fileBytes },
      keyOf: (number) => webPageCandidateId(url, number),
      register: (number) => deps.artifacts.registerWebPage({ url, fileBytes, title }, number),
      isCurrent: (handle) => deps.artifacts.resolve(handle)?.pageRender?.fileBytes === fileBytes,
    },
    signal,
  );
}
