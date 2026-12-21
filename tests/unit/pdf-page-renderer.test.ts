import { describe, expect, it, vi } from "vitest";

import {
  PDF_RENDER_LIMITS,
  PdfPageRenderer,
  type PageSurface,
  type PdfRenderPage,
  type PdfRenderRuntime,
} from "@apps/obsidian/pdfPageRenderer";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const SOURCE = { kind: "vault" as const, path: "Docs/scan.pdf", contentHash: "stat:10:1" };

function setup(options: { pages?: number; failPage?: boolean; hang?: boolean } = {}) {
  const surfaces: Array<PageSurface & { released: boolean }> = [];
  let open = 0;
  const peak = { open: 0 };
  const destroyed = vi.fn(() => {
    open -= 1;
  });
  const cleaned = vi.fn();
  const opened = vi.fn();
  const page: PdfRenderPage = {
    getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => {
      let reject!: (reason: unknown) => void;
      const promise = options.hang
        ? new Promise<unknown>((_, fail) => (reject = fail))
        : Promise.resolve(undefined);
      return { promise, cancel: () => reject(new Error("cancelled")) };
    },
    cleanup: cleaned,
  };
  const runtime: PdfRenderRuntime = {
    loadLibrary: async () => ({
      getDocument: () => {
        opened();
        open += 1;
        peak.open = Math.max(peak.open, open);
        return {
          promise: Promise.resolve({
            numPages: options.pages ?? 5,
            getPage: async () => {
              if (options.failPage) throw new Error("bad page");
              return page;
            },
          }),
          destroy: destroyed,
        };
      },
    }),
    createSurface: () => {
      const surface = {
        canvas: {},
        context: {},
        released: false,
        encode: async () => new Uint8Array([1, 2, 3]),
        release() {
          surface.released = true;
        },
      };
      surfaces.push(surface);
      return surface;
    },
    stat: (path) =>
      path === "Docs/gone.pdf"
        ? { ok: false, message: "The PDF is no longer in the vault." }
        : { ok: true, fingerprint: "stat:10:1" },
    read: async () => new ArrayBuffer(4),
  };
  return { renderer: new PdfPageRenderer(runtime), surfaces, destroyed, cleaned, opened, peak };
}

describe("PdfPageRenderer", () => {
  it("draws a page within the long edge, keeps three pages and frees the canvas and document each time", async () => {
    const { renderer, surfaces, destroyed, cleaned, opened, peak } = setup();

    const first = await renderer.render(SOURCE, 1, { maxEdge: 1000 });
    expect(first).toEqual({
      ok: true,
      bytes: new Uint8Array([1, 2, 3]),
      format: "jpeg",
      width: 750,
      height: 1000,
    });
    await Promise.all([2, 3, 4].map((page) => renderer.render(SOURCE, page, { maxEdge: 1000 })));
    expect(peak.open).toBe(1);
    await renderer.render(SOURCE, 4, { maxEdge: 1000 });
    expect(opened).toHaveBeenCalledTimes(4);
    await renderer.render(SOURCE, 1, { maxEdge: 1000 });
    expect(opened).toHaveBeenCalledTimes(5);

    expect(surfaces.every((surface) => surface.released)).toBe(true);
    expect(destroyed).toHaveBeenCalledTimes(5);
    expect(cleaned).toHaveBeenCalledTimes(5);
  });

  it("fails with its code and message and still frees what it opened", async () => {
    const outcome = async (
      source: Parameters<PdfPageRenderer["render"]>[0],
      page: number,
      options: { pages?: number; failPage?: boolean; maxEdge?: number; aborted?: boolean } = {},
    ) => {
      const made = setup(options);
      const signal = options.aborted ? AbortSignal.abort() : undefined;
      const result = await made.renderer.render(source, page, {
        ...(options.maxEdge ? { maxEdge: options.maxEdge } : {}),
        ...(signal ? { signal } : {}),
      });
      return { result, made };
    };

    expect((await outcome(SOURCE, 6)).result).toEqual({
      ok: false,
      code: "page-out-of-range",
      message: "The PDF has 5 pages.",
    });
    const failing = await outcome(SOURCE, 1, { failPage: true });
    expect(failing.result).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "The page could not be rendered.",
    });
    expect(failing.made.destroyed).toHaveBeenCalledTimes(1);
    expect((await outcome(SOURCE, 1, { maxEdge: 10_000 })).result).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "The page cannot be drawn within the size limits.",
    });
    expect((await outcome({ ...SOURCE, contentHash: "stat:11:1" }, 1)).result).toEqual({
      ok: false,
      code: "document-changed",
      message: "The PDF changed after its pages were listed.",
    });
    expect((await outcome({ ...SOURCE, path: "Docs/gone.pdf" }, 1)).result).toMatchObject({
      ok: false,
      message: "The PDF is no longer in the vault.",
    });
    expect((await outcome(SOURCE, 1, { aborted: true })).result).toMatchObject({
      ok: false,
      message: "Rendering the page was cancelled.",
    });
    expect((await outcome({ ...SOURCE, path: "../x/y.pdf" }, 1)).result).toMatchObject({
      ok: false,
      code: "page-render-failed",
      message: "The file is not a PDF in the vault.",
    });
    expect(
      (await outcome({ kind: "web", url: "https://a.example/x.pdf", fileBytes: 1 }, 1)).result,
    ).toMatchObject({ ok: false, message: "Only vault PDFs can be rendered." });
    expect((await outcome(SOURCE, 0)).result).toMatchObject({
      ok: false,
      code: "page-out-of-range",
    });
  });

  it("cancels a render that does not end at the deadline and frees the canvas and document", async () => {
    const { renderer, surfaces, destroyed } = setup({ hang: true });

    const result = await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () =>
      renderer.render(SOURCE, 1),
    );

    expect(result).toMatchObject({ ok: false, message: "Rendering the page was cancelled." });
    expect(surfaces.every((surface) => surface.released)).toBe(true);
    expect(destroyed).toHaveBeenCalled();
  });
});
