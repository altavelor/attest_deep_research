import { MAX_INSPECTED_PAGES, replacementRatio, type PageFacts } from "@core/media";
import type { DocumentImageRef } from "./images/types";
import type { PdfPageText } from "./PdfExtractor";

function largestImagesByPage(
  refs: readonly DocumentImageRef[],
): Map<number, PageFacts["largestImage"]> {
  const largest = new Map<number, PageFacts["largestImage"]>();
  for (const { locator, width, height } of refs) {
    const [kind, pageText] = locator.split(":", 2);
    const page = kind === "page" ? Number.parseInt(pageText ?? "", 10) : 0;
    if (!(page > 0) || !width || !height) continue;
    const known = largest.get(page);
    if (!known || width * height > known.width * known.height) largest.set(page, { width, height });
  }
  return largest;
}

/** Builds the text facts of one PDF page, without the images it embeds. */
export function pageTextFact(page: PdfPageText): PageFacts {
  return {
    page: page.pageNumber,
    chars: page.text.trim().length,
    replacementRatio: replacementRatio(page.text),
  };
}

/** Adds to each fact the largest image the header scan found on its page. */
export function withLargestImages(
  facts: readonly PageFacts[],
  imageRefs: readonly DocumentImageRef[],
): PageFacts[] {
  const images = largestImagesByPage(imageRefs);
  return facts.map((fact) => {
    const largestImage = images.get(fact.page);
    return largestImage ? { ...fact, largestImage } : fact;
  });
}

/**
 * Builds one fact for each of the first pages of a PDF, empty pages included, from their texts
 * and the header scan of the images they embed.
 */
export function pageFactsFrom(
  pages: readonly PdfPageText[],
  imageRefs: readonly DocumentImageRef[],
): PageFacts[] {
  return withLargestImages(pages.slice(0, MAX_INSPECTED_PAGES).map(pageTextFact), imageRefs);
}
