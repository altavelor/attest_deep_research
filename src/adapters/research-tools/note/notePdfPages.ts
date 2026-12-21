import type { Tool } from "@core/agent";
import { decorateTool } from "../index/decorateTool";
import { listPdfPages, type PdfPageListingDeps } from "../media/pdfPageListing";

function lastPageOf(chunks: unknown): number | undefined {
  if (!Array.isArray(chunks)) return undefined;
  let last: number | undefined;
  for (const chunk of chunks) {
    const source = (chunk as { evidenceSource?: { kind?: unknown; pageNumber?: unknown } } | null)
      ?.evidenceSource;
    if (source?.kind === "pdf" && typeof source.pageNumber === "number") {
      last = Math.max(last ?? 0, source.pageNumber);
    }
  }
  return last;
}

/**
 * Adds the pages of a PDF that cannot be read as text to what `read_note` returns: the pages up
 * to the last one read, or the whole document when it has no text. A note that is not a PDF, or a
 * PDF without such pages, is returned as it is.
 */
export function readingPdfPages(tool: Tool, deps: PdfPageListingDeps): Tool {
  return decorateTool(tool, {
    execute: async (input, context) => {
      const result = await tool.execute(input, context);
      if (!result.ok) return result;
      const value = result.value;
      if (typeof value !== "object" || value === null) return result;
      const { path, chunks } = value as { path?: unknown; chunks?: unknown };
      if (typeof path !== "string" || !/\.pdf$/i.test(path)) return result;
      const listing = await listPdfPages(deps, path, lastPageOf(chunks), context.signal);
      return Object.keys(listing).length > 0
        ? { ...result, value: { ...value, ...listing } }
        : result;
    },
  });
}
