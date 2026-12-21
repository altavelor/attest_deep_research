import { describe, expect, it, vi } from "vitest";

import {
  createPageSurface,
  PDF_RENDER_LIMITS,
  PdfPageRenderer,
  type PageSurface,
  type PdfRenderPage,
  type PdfRenderRuntime,
} from "@apps/obsidian/pdfPageRenderer";
import { settle } from "../support/async";
import { runPastDeadline } from "../support/timers";

const codec = vi.hoisted(() => ({
  shrunk: [] as unknown[],
  failContext: false,
}));

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

vi.mock("@apps/obsidian/imageCodec", () => ({
  createSurface: (width: number, height: number) => ({ width, height }),
  contextOf: () => {
    if (codec.failContext) throw new Error("no context");
    return { fillRect: vi.fn() };
  },
  shrinkSurface: (surface: unknown) => codec.shrunk.push(surface),
  surfaceBlob: vi.fn(),
}));

const SOURCE = { kind: "vault" as const, path: "Docs/scan.pdf", contentHash: "stat:10:1" };
const NEVER = new Promise<never>(() => undefined);

interface Behaviour {
  loading?: "hang";
  getPage?: "hang" | "fail";
  late?: Promise<PdfRenderPage>;
  destroy?: "hang";
  read?: () => void;
  pages?: number;
}

function setup(behaviour: Behaviour = {}) {
  const surfaces: Array<PageSurface & { released: boolean }> = [];
  let open = 0;
  const peak = { open: 0 };
  const destroyed = vi.fn(() => {
    open -= 1;
    return behaviour.destroy === "hang" ? NEVER : undefined;
  });
  const cleaned = vi.fn();
  const opened = vi.fn();
  const rendered = vi.fn();
  const page: PdfRenderPage = {
    getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    render: (parameters) => {
      rendered(parameters);
      return { promise: Promise.resolve(undefined), cancel: vi.fn() };
    },
    cleanup: cleaned,
  };
  const runtime: PdfRenderRuntime = {
    loadLibrary: async () => ({
      getDocument: (options) => {
        opened(options);
        open += 1;
        peak.open = Math.max(peak.open, open);
        return {
          promise:
            behaviour.loading === "hang"
              ? NEVER
              : Promise.resolve({
                  numPages: behaviour.pages ?? 5,
                  getPage: async () => {
                    if (behaviour.getPage === "hang") return behaviour.late ?? NEVER;
                    if (behaviour.getPage === "fail") throw new Error("bad page");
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
    read: async () => {
      behaviour.read?.();
      return new ArrayBuffer(4);
    },
  };
  return {
    renderer: new PdfPageRenderer(runtime),
    behaviour,
    surfaces,
    destroyed,
    cleaned,
    opened,
    rendered,
    peak,
  };
}

describe("PdfPageRenderer", () => {
  it("draws a page within the long edge on one document at a time and frees the canvas and document each time", async () => {
    const { renderer, surfaces, destroyed, cleaned, opened, rendered, peak } = setup();

    const first = await renderer.render(SOURCE, 1, { maxEdge: 1000 });
    expect(first).toEqual({
      ok: true,
      bytes: new Uint8Array([1, 2, 3]),
      format: "jpeg",
      width: 750,
      height: 1000,
    });
    expect(rendered.mock.calls[0]![0]).toMatchObject({ intent: "print" });
    expect(opened.mock.calls[0]![0]).toMatchObject({
      isEvalSupported: false,
      maxImageSize: 40_000_000,
      canvasMaxAreaInBytes: 160_000_000,
    });
    await Promise.all([2, 3, 4].map((page) => renderer.render(SOURCE, page, { maxEdge: 1000 })));
    expect(peak.open).toBe(1);
    expect(await renderer.render(SOURCE, 5, { maxEdge: 1000 })).toMatchObject({ ok: true });

    expect(surfaces.every((surface) => surface.released)).toBe(true);
    expect(destroyed).toHaveBeenCalledTimes(5);
    expect(cleaned).toHaveBeenCalledTimes(5);
  });

  it("keeps the three most recently used pages and drops them all on release", async () => {
    const { renderer, opened } = setup();
    const draw = (page: number) => renderer.render(SOURCE, page, { maxEdge: 1000 });

    for (const page of [1, 2, 3, 1, 4]) await draw(page);
    expect(opened).toHaveBeenCalledTimes(4);
    await draw(1);
    await draw(4);
    expect(opened).toHaveBeenCalledTimes(4);
    await draw(2);
    expect(opened).toHaveBeenCalledTimes(5);
    renderer.release();
    await draw(4);
    expect(opened).toHaveBeenCalledTimes(6);
  });

  it("fails with its code and message and still frees what it opened", async () => {
    const outcome = async (
      source: Parameters<PdfPageRenderer["render"]>[0],
      page: number,
      options: { behaviour?: Behaviour; maxEdge?: number; aborted?: boolean } = {},
    ) => {
      const made = setup(options.behaviour);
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
    const failing = await outcome(SOURCE, 1, { behaviour: { getPage: "fail" } });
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
    const cancelled = await outcome(SOURCE, 1, { aborted: true });
    expect(cancelled.result).toMatchObject({
      ok: false,
      message: "Rendering the page was cancelled.",
    });
    expect(cancelled.made.opened).not.toHaveBeenCalled();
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

  it("does not draw when the run is cancelled while the file is read", async () => {
    const controller = new AbortController();
    const { renderer, opened } = setup({ read: () => controller.abort() });

    const result = await renderer.render(SOURCE, 1, { signal: controller.signal });

    expect(result).toMatchObject({ ok: false, message: "Rendering the page was cancelled." });
    expect(opened).not.toHaveBeenCalled();
  });

  it.each([
    ["the document never opens", { loading: "hang" as const }],
    ["a page never loads", { getPage: "hang" as const }],
    ["the worker never confirms the close", { destroy: "hang" as const, getPage: "hang" as const }],
  ])(
    "settles at the deadline when %s and lets the next render proceed",
    async (_name, behaviour: Behaviour) => {
      const { renderer, surfaces, destroyed, behaviour: live } = setup(behaviour);

      const stuck = await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () =>
        renderer.render(SOURCE, 1),
      );
      delete live.loading;
      delete live.getPage;
      delete live.destroy;
      const next = await renderer.render(SOURCE, 2);

      expect(stuck).toMatchObject({ ok: false, message: "Rendering the page was cancelled." });
      expect(destroyed).toHaveBeenCalled();
      expect(next).toMatchObject({ ok: true });
      expect(surfaces.every((surface) => surface.released)).toBe(true);
    },
  );

  it("frees a page that only arrives after the deadline", async () => {
    let arrive!: (page: PdfRenderPage) => void;
    const late = new Promise<PdfRenderPage>((resolve) => (arrive = resolve));
    const { renderer, cleaned, rendered, behaviour } = setup({ getPage: "hang" });
    behaviour.late = late;

    const stuck = await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () =>
      renderer.render(SOURCE, 1),
    );
    arrive({ getViewport: () => ({ width: 1, height: 1 }), render: vi.fn(), cleanup: cleaned });
    await settle();

    expect(stuck).toMatchObject({ ok: false });
    expect(cleaned).toHaveBeenCalledOnce();
    expect(rendered).not.toHaveBeenCalled();
  });

  it("settles at the abort of the run while pdf.js is stuck", async () => {
    const controller = new AbortController();
    const { renderer, destroyed } = setup({ loading: "hang" });

    const pending = renderer.render(SOURCE, 1, { signal: controller.signal });
    await settle();
    controller.abort();

    expect(await pending).toMatchObject({
      ok: false,
      message: "Rendering the page was cancelled.",
    });
    expect(destroyed).toHaveBeenCalled();
  });
});

describe("createPageSurface", () => {
  it("shrinks the canvas when its context cannot be prepared", () => {
    codec.shrunk.length = 0;
    codec.failContext = true;

    expect(() => createPageSurface(10, 20)).toThrow("no context");
    expect(codec.shrunk).toEqual([{ width: 10, height: 20 }]);
    codec.failContext = false;
  });
});
