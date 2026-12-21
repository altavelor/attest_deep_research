import { loadPdfJs, TFile } from "obsidian";

import type { PageRenderer, PageRenderResult, PdfPageSource } from "@application/ports";
import {
  fitPageToEdge,
  isSafeVaultImagePath,
  vaultFileFingerprint,
  WIRE_IMAGE_MAX_EDGE,
} from "@core/media";
import { scheduleTimeout } from "@shared";
import type { CompositionContext } from "./composition/CompositionContext";
import { contextOf, createSurface, shrinkSurface, surfaceBlob } from "./imageCodec";

export const PDF_RENDER_LIMITS = {
  desktopFileBytes: 32 * 1024 * 1024,
  mobileFileBytes: 16 * 1024 * 1024,
  cachedPages: 3,
  jpegQuality: 0.85,
  timeoutMs: 30_000,
} as const;

export interface PdfRenderPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(parameters: { canvasContext: unknown; viewport: unknown; canvas?: unknown }): {
    promise: Promise<unknown>;
    cancel?(): void;
  };
  cleanup?(): void;
}

export interface PdfRenderDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfRenderPage>;
}

export interface PdfRenderLoadingTask {
  promise: Promise<PdfRenderDocument>;
  destroy(): Promise<void> | void;
}

export interface PdfRenderLibrary {
  getDocument(options: Record<string, unknown>): PdfRenderLoadingTask;
}

export interface PageSurface {
  canvas: unknown;
  context: unknown;
  encode(quality: number): Promise<Uint8Array>;
  release(): void;
}

export type PdfFileStat = { ok: true; fingerprint: string } | { ok: false; message: string };

export interface PdfRenderRuntime {
  loadLibrary(): Promise<PdfRenderLibrary>;
  createSurface(width: number, height: number): PageSurface;
  stat(path: string): PdfFileStat;
  read(path: string, fingerprint: string): Promise<ArrayBuffer | undefined>;
}

type RenderedPage = Extract<PageRenderResult, { ok: true }>;

function failure(
  code: Extract<PageRenderResult, { ok: false }>["code"],
  message: string,
): PageRenderResult {
  return { ok: false, code, message };
}

const CANCELLED = "Rendering the page was cancelled.";

async function quietly(action: () => unknown): Promise<void> {
  try {
    await action();
  } catch {
    return;
  }
}

/**
 * Draws pages of vault PDFs one at a time through pdf.js, so a run holds one document in memory.
 * It refuses a file that changed since the page was listed, bounds the picture by the pixel limit
 * and the render by a deadline, keeps the last few pages and frees the canvas and document on
 * every path.
 */
export class PdfPageRenderer implements PageRenderer {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, RenderedPage>();

  constructor(private readonly runtime: PdfRenderRuntime) {}

  render(
    source: PdfPageSource,
    page: number,
    options: { maxEdge?: number; signal?: AbortSignal } = {},
  ): Promise<PageRenderResult> {
    if (source.kind !== "vault") {
      return Promise.resolve(failure("page-render-failed", "Only vault PDFs can be rendered."));
    }
    if (!isSafeVaultImagePath(source.path) || !/\.pdf$/i.test(source.path)) {
      return Promise.resolve(failure("page-render-failed", "The file is not a PDF in the vault."));
    }
    if (!Number.isInteger(page) || page < 1) {
      return Promise.resolve(failure("page-out-of-range", "The PDF has no such page."));
    }
    const run = this.tail.then(() => this.renderQueued(source, page, options));
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async renderQueued(
    source: Extract<PdfPageSource, { kind: "vault" }>,
    page: number,
    options: { maxEdge?: number; signal?: AbortSignal },
  ): Promise<PageRenderResult> {
    const { signal } = options;
    if (signal?.aborted) return failure("page-render-failed", CANCELLED);
    try {
      const stat = this.runtime.stat(source.path);
      if (!stat.ok) return failure("page-render-failed", stat.message);
      if (source.contentHash !== undefined && source.contentHash !== stat.fingerprint) {
        return failure("document-changed", "The PDF changed after its pages were listed.");
      }
      const maxEdge = Math.floor(options.maxEdge ?? WIRE_IMAGE_MAX_EDGE);
      const key = `${source.path}|${stat.fingerprint}|${page}|${maxEdge}`;
      const kept = this.cache.get(key);
      if (kept) {
        this.cache.delete(key);
        this.cache.set(key, kept);
        return kept;
      }
      const data = await this.runtime.read(source.path, stat.fingerprint);
      if (!data) return failure("document-changed", "The PDF changed while it was read.");
      const drawn = await this.draw(data, page, maxEdge, signal);
      if (drawn.ok) this.remember(key, drawn);
      return drawn;
    } catch {
      return failure("page-render-failed", "The page could not be rendered.");
    }
  }

  private remember(key: string, result: RenderedPage): void {
    this.cache.set(key, result);
    while (this.cache.size > PDF_RENDER_LIMITS.cachedPages) {
      this.cache.delete(this.cache.keys().next().value!);
    }
  }

  private async draw(
    data: ArrayBuffer,
    page: number,
    maxEdge: number,
    signal: AbortSignal | undefined,
  ): Promise<PageRenderResult> {
    let loading: PdfRenderLoadingTask | undefined;
    let pdfPage: PdfRenderPage | undefined;
    let surface: PageSurface | undefined;
    let drawing: ReturnType<PdfRenderPage["render"]> | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      void quietly(() => drawing?.cancel?.());
      void quietly(() => loading?.destroy());
    };
    const deadline = scheduleTimeout(stop, PDF_RENDER_LIMITS.timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const library = await this.runtime.loadLibrary();
      loading = library.getDocument({
        data: new Uint8Array(data),
        isEvalSupported: false,
        useSystemFonts: true,
      });
      const pdf = await loading.promise;
      if (!Number.isInteger(pdf.numPages) || page > pdf.numPages) {
        return failure("page-out-of-range", `The PDF has ${pdf.numPages} pages.`);
      }
      pdfPage = await pdf.getPage(page);
      const fit = fitPageToEdge(pdfPage.getViewport({ scale: 1 }), maxEdge);
      if (!fit) {
        return failure("page-render-failed", "The page cannot be drawn within the size limits.");
      }
      surface = this.runtime.createSurface(fit.width, fit.height);
      drawing = pdfPage.render({
        canvasContext: surface.context,
        viewport: pdfPage.getViewport({ scale: fit.scale }),
        canvas: surface.canvas,
      });
      await drawing.promise;
      if (stopped) throw new Error(CANCELLED);
      const bytes = await surface.encode(PDF_RENDER_LIMITS.jpegQuality);
      if (stopped || bytes.byteLength === 0) throw new Error(CANCELLED);
      return { ok: true, bytes, format: "jpeg", width: fit.width, height: fit.height };
    } catch {
      return failure("page-render-failed", stopped ? CANCELLED : "The page could not be rendered.");
    } finally {
      deadline.cancel();
      signal?.removeEventListener("abort", stop);
      surface?.release();
      await quietly(() => pdfPage?.cleanup?.());
      await quietly(() => loading?.destroy());
    }
  }
}

function createPageSurface(width: number, height: number): PageSurface {
  const canvas = createSurface(width, height);
  const context = contextOf(canvas);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  return {
    canvas,
    context,
    async encode(quality) {
      const blob = await surfaceBlob(canvas, "image/jpeg", quality);
      if (blob.type !== "image/jpeg") throw new Error("The canvas could not encode a JPEG.");
      return new Uint8Array(await blob.arrayBuffer());
    },
    release: () => shrinkSurface(canvas),
  };
}

function vaultRuntime(ctx: CompositionContext): PdfRenderRuntime {
  const limit =
    ctx.isMobile === true ? PDF_RENDER_LIMITS.mobileFileBytes : PDF_RENDER_LIMITS.desktopFileBytes;
  const fileAt = (path: string) => {
    const file = ctx.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : undefined;
  };
  return {
    loadLibrary: async () => (await loadPdfJs()) as PdfRenderLibrary,
    createSurface: createPageSurface,
    stat(path) {
      const file = fileAt(path);
      if (!file) return { ok: false, message: "The PDF is no longer in the vault." };
      if (file.stat.size > limit) {
        return { ok: false, message: "The PDF is larger than the plugin renders." };
      }
      return { ok: true, fingerprint: vaultFileFingerprint(file.stat.size, file.stat.mtime) };
    },
    async read(path, fingerprint) {
      const file = fileAt(path);
      if (!file) return undefined;
      const data = await ctx.app.vault.readBinary(file);
      const after = fileAt(path);
      const same =
        after !== undefined &&
        vaultFileFingerprint(after.stat.size, after.stat.mtime) === fingerprint &&
        data.byteLength === after.stat.size;
      return same ? data : undefined;
    },
  };
}

/** Builds the renderer of vault PDF pages over Obsidian's pdf.js and a canvas. */
export function createPdfPageRenderer(
  ctx: CompositionContext,
  runtime: PdfRenderRuntime = vaultRuntime(ctx),
): PageRenderer {
  return new PdfPageRenderer(runtime);
}
