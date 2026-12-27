import type { PageRenderResult, PdfDocumentSource, PdfPageSource } from "@application/ports";
import { isPageRenderSource } from "@core/media";

type Failure = Extract<PageRenderResult, { ok: false }>;

export function renderFailure(code: Failure["code"], message: string): Failure {
  return { ok: false, code, message };
}

export const RENDER_LIMITS = {
  cachedPages: 3,
  timedOutDocuments: 16,
  abandonedRenders: 3,
  webDocuments: 2,
} as const;

/**
 * The state that renderers of one plugin share: the queue that keeps one render going at a time,
 * the documents whose render hit the deadline and the count of abandoned renders still running.
 */
export class RenderGate {
  tail: Promise<unknown> = Promise.resolve();
  abandoned = 0;
  private readonly timedOut = new Set<string>();

  isBroken(breaker: string): boolean {
    return this.timedOut.has(breaker);
  }

  isBusy(): boolean {
    return this.abandoned >= RENDER_LIMITS.abandonedRenders;
  }

  rememberTimeout(breaker: string): void {
    this.timedOut.delete(breaker);
    this.timedOut.add(breaker);
    while (this.timedOut.size > RENDER_LIMITS.timedOutDocuments) {
      this.timedOut.delete(this.timedOut.values().next().value!);
    }
  }
}

/** The last few pages one renderer drew, the least recently used dropped first. */
export class RenderedPages<T> {
  private readonly pages = new Map<string, T>();

  get(key: string): T | undefined {
    const page = this.pages.get(key);
    if (page !== undefined) {
      this.pages.delete(key);
      this.pages.set(key, page);
    }
    return page;
  }

  set(key: string, page: T): void {
    this.pages.set(key, page);
    while (this.pages.size > RENDER_LIMITS.cachedPages) {
      this.pages.delete(this.pages.keys().next().value!);
    }
  }

  clear(): void {
    this.pages.clear();
  }
}

/** Names the version of a web PDF that its renders belong to. */
export function webIdentity(source: Extract<PdfPageSource, { kind: "web" }>): string {
  return `web|${source.fileBytes}|${source.url}`;
}

/** Tells whether a web source and page can be drawn at all, before any download. */
export function isDrawableWebPage(
  source: Extract<PdfPageSource, { kind: "web" }>,
  page: number,
): boolean {
  return isPageRenderSource({ url: source.url, fileBytes: source.fileBytes, page });
}

/**
 * Loads the bytes of a web PDF. A document that changed is reported as such, and any other
 * failure as a failed render. The bytes belong to the source, so a render takes a copy.
 */
export async function loadWebDocument(
  documents: PdfDocumentSource,
  source: Extract<PdfPageSource, { kind: "web" }>,
  signal: AbortSignal | undefined,
): Promise<Uint8Array | Failure> {
  const loaded = await documents.load(source, signal ? { signal } : undefined);
  if (loaded.ok) return loaded.bytes;
  return renderFailure(
    loaded.code === "document-changed" ? "document-changed" : "page-render-failed",
    loaded.message,
  );
}
