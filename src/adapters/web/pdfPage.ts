import type { PdfPageTextParser } from "@adapters/extractors";
import type { WebPageFetchFailure, WebPageFetchResult } from "@application/ports";
import { pageFetchAbortFailure } from "@application/web";
import { escapePdfPageMarkers, MAX_PDF_PAGES, pdfPageMarker } from "@core/web";
import { withFetchDeadline } from "./fetch/fetchDeadline";
import { fetchFailure } from "./fetch/fetchHttp";
import type { RawPageResult } from "./WebPageFetcher";

export { MAX_PDF_PAGES };
export const PDF_PARSE_TIMEOUT_MS = 20_000;

const PDF_SIGNATURE = new TextEncoder().encode("%PDF-");

type PdfPageResult = { ok: true; content: string; truncated: boolean } | WebPageFetchFailure;

export async function readFetchedPdfPage(
  raw: Extract<RawPageResult, { ok: true }>,
  parser: PdfPageTextParser,
  maxContentChars: number,
  signal?: AbortSignal,
): Promise<WebPageFetchResult> {
  const { url, finalUrl, contentType, bytes, byteLength, redirects } = raw;
  if (
    (contentType === "application/octet-stream" &&
      !new URL(finalUrl).pathname.toLowerCase().endsWith(".pdf")) ||
    !PDF_SIGNATURE.every((byte, index) => bytes[index] === byte)
  ) {
    return fetchFailure("web-fetch-content-type", "Page content type is not supported.", false, {
      contentType,
    });
  }

  const result = await readPdfPage(bytes, parser, maxContentChars, signal);
  if (!result.ok) return result;
  return { ...result, url, finalUrl, contentType: "application/pdf", bytes: byteLength, redirects };
}

export async function readPdfPage(
  bytes: Uint8Array,
  parser: PdfPageTextParser,
  maxContentChars: number,
  signal?: AbortSignal,
): Promise<PdfPageResult> {
  const result = await withFetchDeadline({ signal }, PDF_PARSE_TIMEOUT_MS, (deadline) =>
    collectPdfText(bytes, parser, maxContentChars, deadline.signal),
  );
  return !result.ok && result.error.code === "web-fetch-cancelled"
    ? pageFetchAbortFailure(false)
    : result;
}

async function collectPdfText(
  bytes: Uint8Array,
  parser: PdfPageTextParser,
  maxContentChars: number,
  signal: AbortSignal,
): Promise<PdfPageResult> {
  let content = "";
  let pagesRead = 0;
  let truncated = false;

  try {
    for await (const page of parser.parsePages(new Uint8Array(bytes).buffer, signal)) {
      if (signal.aborted) return pageFetchAbortFailure(false);
      pagesRead += 1;

      const text = page.text.trim();
      if (text) {
        const marker = pageMarker(page.pageNumber, content.length > 0);
        const textRoom = maxContentChars - content.length - marker.length;
        const excerpt = escapePdfPageMarkers(pdfTextPrefix(text, textRoom));
        if (!content && !excerpt) {
          return fetchFailure(
            "web-fetch-empty-content",
            "The PDF text could not fit within the size limit.",
            false,
          );
        }
        if (excerpt) content += marker + excerpt;
        if (excerpt.length < text.length) {
          truncated = true;
          break;
        }
      }

      if (page.hasMore === false) break;
      const nextPageNumber = page.hasMore ? page.pageNumber + 1 : 1;
      const nextMarker = pageMarker(nextPageNumber, true);
      if (
        pagesRead === MAX_PDF_PAGES ||
        (content && maxContentChars - content.length <= nextMarker.length)
      ) {
        truncated = true;
        break;
      }
    }
  } catch {
    return fetchFailure("web-fetch-pdf-unreadable", "The PDF could not be read.", false);
  }

  return content
    ? { ok: true, content, truncated }
    : fetchFailure("web-fetch-empty-content", "The PDF has no text layer.", false);
}

function pageMarker(pageNumber: number, followsText: boolean): string {
  return `${followsText ? "\n\n" : ""}${pdfPageMarker(pageNumber)}\n`;
}

function pdfTextPrefix(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const lastCodePoint = text.codePointAt(maxChars - 1) ?? 0;
  return text.slice(0, lastCodePoint > 0xffff ? maxChars - 1 : maxChars);
}
