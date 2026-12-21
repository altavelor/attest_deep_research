import type { ImageNormalizer, PageRenderer, PdfPageInspector } from "@application/ports";
import { deliverPages, type ImageDeliveryQueue } from "@application/research";
import {
  flagPages,
  MAX_LISTED_PAGES,
  MAX_PICTURES_PER_CALL,
  type PageSignReason,
} from "@core/media";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

export interface PdfPageListingDeps {
  inspector: PdfPageInspector;
  renderer: PageRenderer;
  artifacts: AnswerArtifactRegistry;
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
}

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * Lists the pages of a vault PDF, up to `lastPage` or all of them, whose signs say they cannot be
 * read as text. With pictures available it registers a handle for each listed page and sends the
 * first few to the model through the delivery queue; otherwise it lists page numbers only. A file
 * that cannot be inspected, or without flagged pages, adds nothing.
 */
export async function listPdfPages(
  deps: PdfPageListingDeps,
  path: string,
  lastPage: number | undefined,
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  let inspected: Awaited<ReturnType<PdfPageInspector["inspect"]>>;
  try {
    inspected = await deps.inspector.inspect(path);
  } catch {
    return {};
  }
  if (!inspected) return {};
  const flagged = flagPages(inspected.facts)
    .filter(({ page }) => lastPage === undefined || page <= lastPage)
    .slice(0, MAX_LISTED_PAGES);
  if (flagged.length === 0) return {};
  const { pictures, artifacts } = deps;
  if (!pictures) return { pagesWithoutPicture: flagged.map(({ page }) => page) };

  const { contentHash } = inspected;
  const source = { documentPath: path, ...(contentHash ? { contentHash } : {}) };
  const listed = flagged.flatMap((entry) => {
    const handle = artifacts.registerPage(source, entry.page, fileNameOf(path));
    return handle ? [{ ...entry, handle }] : [];
  });
  if (listed.length === 0) return {};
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
      const delivered = outcomes[index]?.delivered === true;
      if (delivered) artifacts.pin(handle);
      return { imageId: handle, page, reasons, delivered };
    }),
  };
}
