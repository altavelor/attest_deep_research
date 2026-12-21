import { loadPdfJs, TFile } from "obsidian";

import type {
  PageRenderer,
  PageRenderResult,
  PdfDocumentSource,
  PdfPageSource,
} from "@application/ports";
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
import {
  isDrawableWebPage,
  loadWebDocument,
  RENDER_LIMITS,
  RenderGate,
  renderFailure as failure,
} from "./pdfRenderGate";

export const PDF_RENDER_LIMITS = {
  desktopFileBytes: 32 * 1024 * 1024,
  mobileFileBytes: 16 * 1024 * 1024,
  cachedPages: 3,
  jpegQuality: 0.85,
  timeoutMs: 30_000,
  ...RENDER_LIMITS,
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
 * Draws pages of PDFs one at a time through pdf.js, so a run holds one document in memory. A vault
 * file is read from the vault and refused when it changed since the page was listed; a web PDF
 * comes from the document source of the run. It bounds the picture by the pixel limit and the
 * render by a deadline, keeps the last few pages and frees the canvas and document on every path.
 * A document whose render hit the deadline is remembered, and while several abandoned renders are
 * still running new ones are refused, so a hostile file cannot pile up busy workers. Renderers
 * that share a gate share that queue and those limits.
 */
export class PdfPageRenderer implements PageRenderer {
  private readonly cache = new Map<string, RenderedPage>();
  private readonly gate: RenderGate;
  private readonly documents?: PdfDocumentSource;
  private generation = 0;

  constructor(
    private readonly runtime: PdfRenderRuntime,
    options: { documents?: PdfDocumentSource; gate?: RenderGate } = {},
  ) {
    this.gate = options.gate ?? new RenderGate();
    this.documents = options.documents;
  }

  render(
    source: PdfPageSource,
    page: number,
    options: { maxEdge?: number; signal?: AbortSignal } = {},
  ): Promise<PageRenderResult> {
    if (source.kind === "web" && !this.documents) {
      return Promise.resolve(failure("page-render-failed", "Only vault PDFs can be rendered."));
    }
    if (
      source.kind === "vault" &&
      (!isSafeVaultImagePath(source.path) || !/\.pdf$/i.test(source.path))
    ) {
      return Promise.resolve(failure("page-render-failed", "The file is not a PDF in the vault."));
    }
    if (!Number.isInteger(page) || page < 1) {
      return Promise.resolve(failure("page-out-of-range", "The PDF has no such page."));
    }
    if (source.kind === "web" && !isDrawableWebPage(source, page)) {
      return Promise.resolve(failure("page-render-failed", "The address is not a web PDF."));
    }
    const run = this.gate.tail.then(() => this.renderQueued(source, page, options));
    this.gate.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  release(): void {
    this.generation += 1;
    this.cache.clear();
    this.documents?.dispose();
  }

  private async renderQueued(
    source: PdfPageSource,
    page: number,
    options: { maxEdge?: number; signal?: AbortSignal },
  ): Promise<PageRenderResult> {
    const { signal } = options;
    if (signal?.aborted) return failure("page-render-failed", CANCELLED);
    const generation = this.generation;
    try {
      let identity: string;
      let fingerprint = "";
      if (source.kind === "vault") {
        const stat = this.runtime.stat(source.path);
        if (!stat.ok) return failure("page-render-failed", stat.message);
        if (source.contentHash !== undefined && source.contentHash !== stat.fingerprint) {
          return failure("document-changed", "The PDF changed after its pages were listed.");
        }
        fingerprint = stat.fingerprint;
        identity = `${source.path}|${fingerprint}`;
      } else {
        identity = `web|${source.fileBytes}|${source.url}`;
      }
      const maxEdge = Math.floor(options.maxEdge ?? WIRE_IMAGE_MAX_EDGE);
      const key = `${identity}|${page}|${maxEdge}`;
      const kept = this.cache.get(key);
      if (kept) {
        this.cache.delete(key);
        this.cache.set(key, kept);
        return kept;
      }
      if (this.gate.isBroken(identity)) {
        return failure("page-render-failed", REFUSED_AFTER_TIMEOUT);
      }
      if (this.gate.isBusy()) return failure("page-render-failed", REFUSED_WHILE_BUSY);
      const read =
        source.kind === "vault"
          ? await this.runtime.read(source.path, fingerprint)
          : await loadWebDocument(this.documents!, source, signal);
      if (read === undefined) {
        return failure("document-changed", "The PDF changed while it was read.");
      }
      if ("ok" in read) return read;
      const drawn = await this.draw({ data: read }, page, maxEdge, signal, identity);
      if (drawn.ok && generation === this.generation) this.remember(key, drawn);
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
        if (timedOut) this.gate.rememberTimeout(breaker);
        abandoned = true;
        this.gate.abandoned += 1;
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
        if (abandoned) this.gate.abandoned -= 1;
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

const gates = new WeakMap<object, RenderGate>();

/**
 * Builds the renderer of PDF pages over Obsidian's pdf.js and a canvas: vault pages always, web
 * pages when a document source is given. Every renderer of one plugin shares its queue and limits.
 */
export function createPdfPageRenderer(
  ctx: CompositionContext,
  documents?: PdfDocumentSource,
  runtime: PdfRenderRuntime = vaultRuntime(ctx),
): PageRenderer {
  const owner = ctx.app ?? ctx;
  let gate = gates.get(owner);
  if (!gate) gates.set(owner, (gate = new RenderGate()));
  return new PdfPageRenderer(runtime, { ...(documents ? { documents } : {}), gate });
}
