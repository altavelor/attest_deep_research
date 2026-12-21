import type { ImageNormalizer, PageRenderer, PdfPageInspector } from "@application/ports";
import { deliverPages, type ImageDeliveryQueue } from "@application/research";
import {
  flagPages,
  MAX_LISTED_PAGES,
  MAX_PAGE_HANDLES_PER_RUN,
  MAX_PICTURES_PER_CALL,
  pageCandidateId,
  type PageSignReason,
} from "@core/media";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

/** The pages one run has registered and still counts, and the ones it tried and could not deliver. */
export interface PdfPageRunState {
  registered: Set<string>;
  failed: Set<string>;
}

export interface PdfPageListingDeps {
  inspector: PdfPageInspector;
  renderer: PageRenderer;
  artifacts: AnswerArtifactRegistry;
  run: PdfPageRunState;
  pictures?: { normalizer: ImageNormalizer; queue: ImageDeliveryQueue };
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

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function omitted(count: number): { omittedPages?: number } {
  return count > 0 ? { omittedPages: count } : {};
}

/**
 * Lists the pages of a vault PDF, up to `lastPage` or all of them, whose signs say they cannot be
 * read as text. With pictures available it lists the flagged pages not yet in view or tried, a
 * few at a time, registers a handle for each and sends the first ones to the model through the
 * delivery queue; otherwise it lists page numbers only. `omittedPages` counts the flagged pages
 * left for a later read. A file that cannot be inspected, a cancelled read or a PDF without
 * flagged pages adds nothing.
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
  const { pictures, artifacts, run } = deps;
  if (!pictures) {
    const numbers = flagged.slice(0, MAX_LISTED_PAGES).map(({ page }) => page);
    return numbers.length > 0
      ? { pagesWithoutPicture: numbers, ...omitted(flagged.length - numbers.length) }
      : {};
  }

  const { contentHash } = inspected;
  const keyOf = (page: number) => pageCandidateId(path, page);
  const inView = (page: number) => {
    const handle = artifacts.handleFor(keyOf(page));
    return (
      handle !== undefined &&
      artifacts.resolve(handle)?.vaultSource?.contentHash === contentHash &&
      pictures.queue.view(handle) !== undefined
    );
  };
  const pending = flagged.filter(({ page }) => !run.failed.has(keyOf(page)) && !inView(page));
  if (pending.length === 0) return {};
  if (pictures.queue.remaining === 0) return omitted(pending.length);

  const source = { documentPath: path, ...(contentHash ? { contentHash } : {}) };
  const listed: Array<{ page: number; reasons: PageSignReason[]; handle: string }> = [];
  for (const entry of pending) {
    if (listed.length >= MAX_LISTED_PAGES) break;
    const key = keyOf(entry.page);
    const crowded =
      run.registered.size >= MAX_PAGE_HANDLES_PER_RUN ||
      run.failed.size >= MAX_PAGE_HANDLES_PER_RUN * 2;
    if (!run.registered.has(key) && crowded) continue;
    const handle = artifacts.registerPage(source, entry.page, fileNameOf(path));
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
    { kind: "vault", path, ...(contentHash ? { contentHash } : {}) },
    listed,
  );
  return {
    pagesNeedingPicture: listed.map(({ handle, page, reasons }, index) => {
      const outcome = outcomes[index];
      const delivered = outcome?.delivered === true;
      if (delivered) artifacts.pin(handle);
      if (outcome?.failed) {
        run.failed.add(keyOf(page));
        run.registered.delete(keyOf(page));
      }
      return { imageId: handle, page, reasons, delivered };
    }),
    ...omitted(pending.length - listed.length),
  };
}
