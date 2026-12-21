import { TFile } from "obsidian";

import { PdfExtractor } from "@adapters/extractors";
import type { PdfPageInspector, PdfPageServices } from "@application/ports";
import { isSafeVaultImagePath, vaultFileFingerprint, type PageFacts } from "@core/media";
import { createPdfPageRenderer, PDF_RENDER_LIMITS } from "../pdfPageRenderer";
import type { CompositionContext } from "./CompositionContext";
import { pdfPageConcurrency } from "./mobileIndexingPolicy";

const KEPT_INSPECTIONS = 8;

type Inspection = NonNullable<Awaited<ReturnType<PdfPageInspector["inspect"]>>>;

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Reads the signs of every page of a vault PDF through the extractor that already parses and
 * caches its text, and keeps the last few results by file fingerprint. A file that is not a PDF in
 * the vault, is over the render size limit or cannot be read yields undefined.
 */
export function createPdfPageInspector(ctx: CompositionContext): PdfPageInspector {
  const extractor = new PdfExtractor({
    cache: ctx.pdfTextCache,
    pageConcurrency: pdfPageConcurrency(ctx.isMobile === true),
  });
  const limit =
    ctx.isMobile === true ? PDF_RENDER_LIMITS.mobileFileBytes : PDF_RENDER_LIMITS.desktopFileBytes;
  const kept = new Map<string, { fingerprint: string; inspection: Inspection }>();
  const inFlight = new Map<string, Promise<Inspection | undefined>>();

  const read = async (
    path: string,
    file: TFile,
    fingerprint: string,
  ): Promise<Inspection | undefined> => {
    let facts: PageFacts[];
    try {
      const data = await ctx.app.vault.readBinary(file);
      if (data.byteLength !== file.stat.size) return undefined;
      facts = await extractor.inspectPages({
        path,
        data,
        modifiedTime: file.stat.mtime,
        size: file.stat.size,
      });
    } catch {
      return undefined;
    }
    const inspection = { pages: facts.length, facts, contentHash: fingerprint };
    kept.delete(path);
    kept.set(path, { fingerprint, inspection });
    while (kept.size > KEPT_INSPECTIONS) kept.delete(kept.keys().next().value!);
    return inspection;
  };

  return {
    async inspect(path, options) {
      if (options?.signal?.aborted) return undefined;
      if (!isSafeVaultImagePath(path) || !/\.pdf$/i.test(path)) return undefined;
      const file = ctx.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.stat.size > limit) return undefined;
      const fingerprint = vaultFileFingerprint(file.stat.size, file.stat.mtime);
      const known = kept.get(path);
      if (known?.fingerprint === fingerprint) return known.inspection;
      const key = `${path}|${fingerprint}`;
      let pending = inFlight.get(key);
      if (!pending) {
        pending = read(path, file, fingerprint).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return options?.signal ? untilAborted(pending, options.signal) : pending;
    },
  };
}

/** Builds the renderer and the inspector of vault PDF pages, both of which a plugin builds once. */
export function createPdfPageServices(ctx: CompositionContext): PdfPageServices {
  return { renderer: createPdfPageRenderer(ctx), inspector: createPdfPageInspector(ctx) };
}
