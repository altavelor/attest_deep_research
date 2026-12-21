import { loadPdfJs, TFile } from "obsidian";

import type { PageRenderer, PageRenderResult, PdfPageSource } from "@application/ports";
import {
  fitPageToEdge,
  IMAGE_EXTRACTION_LIMITS,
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
  timedOutDocuments: 16,
  abandonedRenders: 3,
} as const;

export interface PdfRenderPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(parameters: {
    canvasContext: unknown;
    viewport: unknown;
    canvas?: unknown;
    intent?: string;
  }): {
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
const TIMED_OUT = "The page took too long to render.";
const REFUSED_AFTER_TIMEOUT = "This PDF took too long to render earlier, so it is not drawn again.";
const REFUSED_WHILE_BUSY = "Earlier renders are still being stopped; try again later.";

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
 * every path. A document whose render hit the deadline is remembered, and while several abandoned
 * renders are still running new ones are refused, so a hostile file cannot pile up busy workers.
 */
export class PdfPageRenderer implements PageRenderer {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, RenderedPage>();
  private readonly timedOut = new Set<string>();
  private abandoned = 0;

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

  release(): void {
    this.cache.clear();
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
      const breaker = `${source.path}|${stat.fingerprint}`;
      if (this.timedOut.has(breaker)) return failure("page-render-failed", REFUSED_AFTER_TIMEOUT);
      if (this.abandoned >= PDF_RENDER_LIMITS.abandonedRenders) {
        return failure("page-render-failed", REFUSED_WHILE_BUSY);
      }
      const holder = { data: await this.runtime.read(source.path, stat.fingerprint) };
      if (!holder.data) return failure("document-changed", "The PDF changed while it was read.");
      const drawn = await this.draw(holder, page, maxEdge, signal, breaker);
      if (drawn.ok) this.remember(key, drawn);
      return drawn;
    } catch {
      return failure("page-render-failed", "The page could not be rendered.");
    }
  }

  private rememberTimeout(breaker: string): void {
    this.timedOut.delete(breaker);
    this.timedOut.add(breaker);
    while (this.timedOut.size > PDF_RENDER_LIMITS.timedOutDocuments) {
      this.timedOut.delete(this.timedOut.values().next().value!);
    }
  }

  private remember(key: string, result: RenderedPage): void {
    this.cache.set(key, result);
    while (this.cache.size > PDF_RENDER_LIMITS.cachedPages) {
      this.cache.delete(this.cache.keys().next().value!);
    }
  }

  /**
   * Draws one page and settles at the deadline or on abort whatever pdf.js is doing: the work is
   * raced against a stop, and every resource is released without waiting for the worker.
   */
  private draw(
    holder: { data: ArrayBuffer | undefined },
    page: number,
    maxEdge: number,
    signal: AbortSignal | undefined,
    breaker: string,
  ): Promise<PageRenderResult> {
    return new Promise<PageRenderResult>((resolve) => {
      let loading: PdfRenderLoadingTask | undefined;
      let pdfPage: PdfRenderPage | undefined;
      let surface: PageSurface | undefined;
      let drawing: ReturnType<PdfRenderPage["render"]> | undefined;
      let settled = false;
      let abandoned = false;
      const release = () => {
        const owned = { loading, pdfPage, surface, drawing };
        loading = pdfPage = surface = drawing = undefined;
        void quietly(() => owned.surface?.release());
        void quietly(() => owned.drawing?.cancel?.());
        void quietly(() => owned.pdfPage?.cleanup?.());
        void quietly(() => owned.loading?.destroy());
      };
      const finish = (result: PageRenderResult) => {
        if (settled) return;
        settled = true;
        deadline.cancel();
        signal?.removeEventListener("abort", stop);
        holder.data = undefined;
        release();
        resolve(result);
      };
      const stopWith = (message: string, timedOut: boolean) => {
        if (settled) return;
        if (timedOut) this.rememberTimeout(breaker);
        abandoned = true;
        this.abandoned += 1;
        finish(failure("page-render-failed", message));
      };
      const stop = () => stopWith(CANCELLED, false);
      const deadline = scheduleTimeout(
        () => stopWith(TIMED_OUT, true),
        PDF_RENDER_LIMITS.timeoutMs,
      );
      signal?.addEventListener("abort", stop, { once: true });
      const work = async (): Promise<PageRenderResult> => {
        const library = await this.runtime.loadLibrary();
        if (settled || !holder.data) return failure("page-render-failed", CANCELLED);
        loading = library.getDocument({
          data: new Uint8Array(holder.data),
          isEvalSupported: false,
          useSystemFonts: true,
          maxImageSize: IMAGE_EXTRACTION_LIMITS.maxPixels,
          canvasMaxAreaInBytes: IMAGE_EXTRACTION_LIMITS.maxPixels * 4,
        });
        holder.data = undefined;
        const pdf = await loading.promise;
        if (settled) return failure("page-render-failed", CANCELLED);
        if (!Number.isInteger(pdf.numPages) || page > pdf.numPages) {
          return failure("page-out-of-range", `The PDF has ${pdf.numPages} pages.`);
        }
        pdfPage = await pdf.getPage(page);
        if (settled) return failure("page-render-failed", CANCELLED);
        const fit = fitPageToEdge(pdfPage.getViewport({ scale: 1 }), maxEdge);
        if (!fit) {
          return failure("page-render-failed", "The page cannot be drawn within the size limits.");
        }
        surface = this.runtime.createSurface(fit.width, fit.height);
        drawing = pdfPage.render({
          canvasContext: surface.context,
          viewport: pdfPage.getViewport({ scale: fit.scale }),
          canvas: surface.canvas,
          intent: "print",
        });
        await drawing.promise;
        if (settled) return failure("page-render-failed", CANCELLED);
        const bytes = await surface.encode(PDF_RENDER_LIMITS.jpegQuality);
        if (settled || bytes.byteLength === 0) {
          return failure("page-render-failed", "The page could not be rendered.");
        }
        return { ok: true, bytes, format: "jpeg", width: fit.width, height: fit.height };
      };
      if (signal?.aborted) return finish(failure("page-render-failed", CANCELLED));
      const done = (result: PageRenderResult) => {
        if (abandoned) this.abandoned -= 1;
        if (settled) release();
        finish(result);
      };
      work().then(done, () =>
        done(failure("page-render-failed", "The page could not be rendered.")),
      );
    });
  }
}

export function createPageSurface(width: number, height: number): PageSurface {
  const canvas = createSurface(width, height);
  let context: ReturnType<typeof contextOf>;
  try {
    context = contextOf(canvas);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  } catch (error) {
    shrinkSurface(canvas);
    throw error;
  }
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
