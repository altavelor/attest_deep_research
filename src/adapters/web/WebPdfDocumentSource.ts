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
const REMEMBERED_FAILURES = 32;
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

const cancelled = () => failureOf("web-fetch-cancelled");

function untilCancelled(
  pending: Promise<PdfDocumentResult>,
  signal: AbortSignal | undefined,
): Promise<PdfDocumentResult> {
  if (!signal) return pending;
  return new Promise((resolve) => {
    const stop = () => resolve(cancelled());
    signal.addEventListener("abort", stop, { once: true });
    void pending.then((result) => {
      signal.removeEventListener("abort", stop);
      resolve(result);
    });
  });
}

/**
 * Downloads a web PDF again to draw a page of it, through the page fetcher that checks the
 * address, throttles the host and caps the size. It keeps at most two documents, within one
 * download cap in all, and a document whose length differs from the one the page was listed at is
 * reported as changed. Calls for one document share a download, a document that failed is not
 * downloaded again, and `dispose` stops the downloads and frees every document.
 */
export class WebPdfDocumentSource implements PdfDocumentSource {
  private readonly fetcher: WebPageFetcher;
  private readonly maxBytes: number;
  private readonly documents = new Map<string, Uint8Array>();
  private readonly failures = new Map<string, PdfDocumentResult>();
  private readonly loading = new Map<string, Promise<PdfDocumentResult>>();
  private run = new AbortController();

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
    if (signal?.aborted) return cancelled();
    if (!validatePublicWebUrl(url).ok) return failureOf("unsafe-web-url");
    const key = `${fileBytes}|${url}`;
    const kept = this.documents.get(key);
    if (kept) {
      this.documents.delete(key);
      this.documents.set(key, kept);
      return { ok: true, bytes: kept };
    }
    const failed = this.failures.get(key);
    if (failed) return failed;
    let pending = this.loading.get(key);
    if (!pending) {
      pending = this.download(key, url, fileBytes);
      this.loading.set(key, pending);
    }
    return untilCancelled(pending, signal);
  }

  dispose(): void {
    this.run.abort();
    this.run = new AbortController();
    this.documents.clear();
    this.failures.clear();
    this.loading.clear();
  }

  private async download(key: string, url: string, fileBytes: number): Promise<PdfDocumentResult> {
    const { signal } = this.run;
    const result = await this.fetchDocument(url, fileBytes, signal);
    if (signal.aborted) return result.ok ? cancelled() : result;
    this.loading.delete(key);
    if (result.ok) this.keep(key, result.bytes);
    else this.remember(key, result);
    return result;
  }

  private async fetchDocument(
    url: string,
    fileBytes: number,
    signal: AbortSignal,
  ): Promise<PdfDocumentResult> {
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
    return { ok: true, bytes };
  }

  private remember(key: string, failure: PdfDocumentResult): void {
    this.failures.set(key, failure);
    while (this.failures.size > REMEMBERED_FAILURES) {
      this.failures.delete(this.failures.keys().next().value!);
    }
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
