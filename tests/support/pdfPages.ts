import { vi } from "vitest";

import type { PageRenderResult, PdfPageInspector } from "@application/ports";
import type { PageFacts } from "@core/media";

export const PAGE_FINGERPRINT = "stat:100:1";

/** Facts of a document whose listed pages have no text and whose others have a full page of it. */
export function pageFactsOf(pages: number, empty: readonly number[] = []): PageFacts[] {
  return Array.from({ length: pages }, (_, index) => ({
    page: index + 1,
    chars: empty.includes(index + 1) ? 0 : 1000,
    replacementRatio: 0,
  }));
}

/** A renderer that draws every page except the failing ones, and an inspector over the given facts. */
export function fakePdfPages(facts: PageFacts[], failing: readonly number[] = []) {
  const renderer = {
    release: vi.fn(),
    render: vi.fn(async (_source: unknown, page: number): Promise<PageRenderResult> =>
      failing.includes(page)
        ? { ok: false, code: "page-render-failed", message: "The page could not be rendered." }
        : { ok: true, bytes: new Uint8Array([page]), format: "jpeg", width: 600, height: 800 },
    ),
  };
  const inspector: PdfPageInspector = {
    inspect: vi.fn(async () => ({
      pages: facts.length,
      facts,
      contentHash: PAGE_FINGERPRINT,
    })),
  };
  return { renderer, inspector };
}

/** The per-run page state a listing keeps. */
export function pdfRun() {
  return { registered: new Set<string>(), failed: new Set<string>() };
}
