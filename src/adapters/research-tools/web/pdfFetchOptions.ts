import type { WebPageFetchOptions } from "@application/ports";

/** How a run downloads PDFs: the largest file it takes and whether it takes one without text. */
export interface PdfFetchPolicy {
  maxBytes: number;
  acceptNoText: boolean;
}

/** The fetch options a policy adds to a page download; none without a policy. */
export function pdfFetchOptions(
  policy: PdfFetchPolicy | undefined,
): Pick<WebPageFetchOptions, "maxPdfResponseBytes" | "acceptNoText"> {
  if (!policy) return {};
  return {
    maxPdfResponseBytes: policy.maxBytes,
    ...(policy.acceptNoText ? { acceptNoText: true } : {}),
  };
}
