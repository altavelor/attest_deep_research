import type { PdfPageInfo } from "@core/chat/chatWebPage";
import { firstPdfPageMarkerOffset, pagePositions } from "@core/web";
import {
  listWebPdfPages,
  type PdfPageDeliveryDeps,
  type PdfPageListing,
} from "../media/pdfPageListing";
import type { PassageSpan } from "./pageSearchImages";
import type { PageSearchDeps } from "./recordPagePassages";

export interface PdfListingDeps {
  pdfPages?: PdfPageDeliveryDeps;
}

/**
 * Tells which pages of a PDF the characters from `start` to `end` of its stored text cover, by
 * the page markers. Pages without text have no marker, so a range that reaches the start of the
 * text covers the pages before the first marker and one that reaches its end covers the pages
 * after the last. A document without text is listed whole, so it has no range.
 */
export function pdfPagesOfRange(
  text: string,
  start: number,
  end: number,
  pdf: PdfPageInfo,
): { first: number; last: number } | undefined {
  if (pdf.noText) return undefined;
  const [from, to] = pagePositions(text, [start, Math.max(start, end - 1)], { pdfPages: true });
  const opens = start <= (firstPdfPageMarkerOffset(text) ?? 0);
  const first = opens ? 1 : (from?.pdfPage ?? 1);
  const last = end >= text.length ? pdf.pages : (to?.pdfPage ?? first);
  return { first, last: Math.max(first, last) };
}

/** Lists the flagged pages of a stored PDF page for the text a tool returned between two offsets. */
export async function pdfListingOfText(
  deps: PdfListingDeps,
  page: { url: string; title: string; pdf?: PdfPageInfo },
  text: string,
  span: { start: number; end: number },
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  const { pdfPages } = deps;
  const { pdf } = page;
  if (!pdfPages || !pdf || pdf.flagged.length === 0) return {};
  const range = pdfPagesOfRange(text, span.start, span.end, pdf);
  return listWebPdfPages(pdfPages, page, range, signal);
}

/**
 * Lists the flagged pages of the first stored PDF among the passages a tool returned, for the
 * span the passages of that page cover. Anything else adds nothing.
 */
export async function pdfListingOfPassages(
  deps: Pick<PageSearchDeps, "webPages" | "pdfPages">,
  passages: readonly PassageSpan[],
  signal?: AbortSignal,
): Promise<PdfPageListing> {
  if (!deps.pdfPages) return {};
  try {
    for (const { evidenceId } of passages) {
      const record = await deps.webPages.get(evidenceId);
      if (!record?.pdf || record.pdf.flagged.length === 0) continue;
      const own = passages.filter((passage) => passage.evidenceId === evidenceId);
      const text = await deps.webPages.text(evidenceId);
      if (text === undefined || signal?.aborted) return {};
      return pdfListingOfText(
        deps,
        record,
        text,
        {
          start: Math.min(...own.map(({ offset }) => offset)),
          end: Math.max(...own.map(({ offset, length }) => offset + length)),
        },
        signal,
      );
    }
  } catch {
    return {};
  }
  return {};
}
