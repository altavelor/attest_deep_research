import type { PdfDocumentResult, PdfDocumentSource, PdfPageSource } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { withFetchDeadline } from "./fetch/fetchDeadline";
import { HostRequestThrottle } from "./HostRequestThrottle";
import type { ImageTransport } from "./images/imageFetcher";
import { WebPageFetcher, isPdfPageContentType } from "./WebPageFetcher";

const PDF_ACCEPT = "application/pdf,application/x-pdf";
const PDF_FETCH_CONCURRENCY = 2;
const PDF_FETCH_INTERVAL_MS = 250;
const PDF_REQUEST_TIMEOUT_MS = 60_000;
const PDF_LOAD_TIMEOUT_MS = 90_000;
const KEPT_DOCUMENTS = 2;
const PDF_SIGNATURE = new TextEncoder().encode("%PDF-");

export interface WebPdfDocumentSourceOptions {
  fetcher: WebPageFetcher;
  maxBytes: number;
}

/** Builds the page fetcher that PDF downloads use, with its own host throttle. */
export function createPdfDocumentFetcher(transport: ImageTransport): WebPageFetcher {
  return new WebPageFetcher({
    requestPage: (url, timeoutMs, signal) =>
      transport(
        url,
        { method: "GET", headers: { accept: PDF_ACCEPT }, redirect: "manual", signal },
        timeoutMs,
      ),
    throttle: new HostRequestThrottle({
      maxConcurrent: PDF_FETCH_CONCURRENCY,
      perHostIntervalMs: PDF_FETCH_INTERVAL_MS,
    }),
    defaultTimeoutMs: PDF_REQUEST_TIMEOUT_MS,
  });
}

function unavailable(message: string): PdfDocumentResult {
  return { ok: false, code: "document-unavailable", message };
}

function pathEndsWithPdf(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".pdf");
  } catch {
    return false;
  }
}

function failureOf(code: string): PdfDocumentResult {
  switch (code) {
    case "unsafe-web-url":
      return unavailable("The PDF address is not allowed.");
    case "web-fetch-response-too-large":
      return unavailable("The PDF is larger than the plugin loads.");
    case "web-fetch-cancelled":
      return unavailable("Loading the PDF was cancelled.");
    default:
      return unavailable("The PDF could not be downloaded.");
  }
}

/**
 * Downloads a web PDF again to draw a page of it, through the page fetcher that checks the
 * address, throttles the host and caps the size. It keeps at most two documents, within one
 * download cap in all, and a document whose length differs from the one the page was listed at is
 * reported as changed. `dispose` frees every document, and a download still running then is not kept.
 */
export class WebPdfDocumentSource implements PdfDocumentSource {
  private readonly fetcher: WebPageFetcher;
  private readonly maxBytes: number;
  private readonly documents = new Map<string, Uint8Array>();
  private generation = 0;

  constructor(options: WebPdfDocumentSourceOptions) {
    this.fetcher = options.fetcher;
    this.maxBytes = options.maxBytes;
  }

  async load(
    source: PdfPageSource,
    options: { signal?: AbortSignal } = {},
  ): Promise<PdfDocumentResult> {
    if (source.kind !== "web") return unavailable("Only web PDFs are loaded here.");
    const { url, fileBytes } = source;
    const { signal } = options;
    if (signal?.aborted) return failureOf("web-fetch-cancelled");
    if (!validatePublicWebUrl(url).ok) return failureOf("unsafe-web-url");
    const key = `${fileBytes}|${url}`;
    const kept = this.documents.get(key);
    if (kept) {
      this.documents.delete(key);
      this.documents.set(key, kept);
      return { ok: true, bytes: kept };
    }
    const generation = this.generation;
    const loaded = await withFetchDeadline({ signal }, PDF_LOAD_TIMEOUT_MS, (deadline) =>
      this.fetcher.fetch(
        url,
        {
          timeoutMs: PDF_REQUEST_TIMEOUT_MS,
          maxResponseBytes: this.maxBytes,
          maxPdfResponseBytes: this.maxBytes,
          signal: deadline.signal,
        },
        isPdfPageContentType,
        false,
      ),
    );
    if (!loaded.ok) {
      return failureOf("result" in loaded ? loaded.result.error.code : loaded.error.code);
    }
    const { bytes, contentType, finalUrl } = loaded;
    if (
      !PDF_SIGNATURE.every((byte, index) => bytes[index] === byte) ||
      (contentType === "application/octet-stream" && !pathEndsWithPdf(finalUrl))
    ) {
      return unavailable("The address no longer serves a PDF.");
    }
    if (bytes.byteLength !== fileBytes) {
      return {
        ok: false,
        code: "document-changed",
        message: "The PDF changed after its pages were listed.",
      };
    }
    if (generation === this.generation) this.keep(key, bytes);
    return { ok: true, bytes };
  }

  dispose(): void {
    this.generation += 1;
    this.documents.clear();
  }

  private keep(key: string, bytes: Uint8Array): void {
    this.documents.set(key, bytes);
    let total = 0;
    for (const document of this.documents.values()) total += document.byteLength;
    for (const [oldest, document] of this.documents) {
      if (this.documents.size <= KEPT_DOCUMENTS && total <= this.maxBytes) break;
      if (oldest === key) break;
      this.documents.delete(oldest);
      total -= document.byteLength;
    }
  }
}
