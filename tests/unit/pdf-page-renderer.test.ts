import { describe, expect, it, vi } from "vitest";

import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import {
  createPageSurface,
  createPdfPageRenderer,
  PDF_RENDER_LIMITS,
  PdfPageRenderer,
  type PageSurface,
  type PdfRenderPage,
  type PdfRenderRuntime,
} from "@apps/obsidian/pdfPageRenderer";
import type { PdfDocumentSource } from "@application/ports";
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
  loading?: "hang" | "gate";
  getPage?: "hang" | "fail";
  late?: Promise<PdfRenderPage>;
  destroy?: "hang";
  read?: () => void;
  pages?: number;
}

function setup(behaviour: Behaviour = {}, documents?: PdfDocumentSource) {
  const surfaces: Array<PageSurface & { released: boolean }> = [];
  let open = 0;
  const peak = { open: 0 };
  const destroyed = vi.fn(() => {
    open -= 1;
    return behaviour.destroy === "hang" ? NEVER : undefined;
  });
  const gates: Array<(reason: unknown) => void> = [];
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
            behaviour.loading === "gate"
              ? new Promise<never>((_, reject) => gates.push(reject))
              : behaviour.loading === "hang"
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
    renderer: new PdfPageRenderer(runtime, documents ? { documents } : {}),
    behaviour,
    surfaces,
    destroyed,
    cleaned,
    opened,
    rendered,
    peak,
    gates,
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

  it("draws a page of a web PDF from a copy of the document source's bytes and releases the source with the run", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const dispose = vi.fn();
    const load = vi.fn<PdfDocumentSource["load"]>(async () => ({ ok: true, bytes }));
    const { renderer, opened } = setup({}, { load, dispose });
    const web = { kind: "web" as const, url: "https://a.example/x.pdf", fileBytes: 3 };

    expect(await renderer.render(web, 2)).toMatchObject({ ok: true });
    expect(await renderer.render(web, 2)).toMatchObject({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    const handed = opened.mock.calls[0]![0].data as Uint8Array;
    expect(handed).toEqual(bytes);
    expect(handed.buffer).not.toBe(bytes.buffer);

    load.mockResolvedValueOnce({
      ok: false,
      code: "document-changed",
      message: "The PDF changed after its pages were listed.",
    });
    expect(await renderer.render({ ...web, fileBytes: 4 }, 1)).toEqual({
      ok: false,
      code: "document-changed",
      message: "The PDF changed after its pages were listed.",
    });
    load.mockResolvedValueOnce({
      ok: false,
      code: "document-unavailable",
      message: "The PDF could not be downloaded.",
    });
    expect(await renderer.render({ ...web, url: "https://b.example/x.pdf" }, 1)).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "The PDF could not be downloaded.",
    });
    expect(await renderer.render({ ...web, url: "https://u:p@a.example/x.pdf" }, 1)).toMatchObject({
      ok: false,
      message: "The address is not a web PDF.",
    });

    load.mockImplementationOnce(async () => {
      renderer.release();
      return { ok: true, bytes };
    });
    expect(await renderer.render({ ...web, fileBytes: 5 }, 1)).toMatchObject({ ok: true });
    expect(dispose).toHaveBeenCalledTimes(1);
    await renderer.render({ ...web, fileBytes: 5 }, 1);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it("draws a vault page while the download of a web PDF has not ended", async () => {
    const load = vi.fn<PdfDocumentSource["load"]>(() => NEVER);
    const { renderer, opened } = setup({}, { load, dispose: vi.fn() });

    void renderer.render({ kind: "web", url: "https://a.example/x.pdf", fileBytes: 3 }, 1);
    const drawn = await renderer.render(SOURCE, 1);

    expect(drawn).toMatchObject({ ok: true });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("downloads no third web PDF while two web renders wait for the queue", async () => {
    const load = vi.fn<PdfDocumentSource["load"]>(async () => ({
      ok: true,
      bytes: new Uint8Array([1]),
    }));
    const { renderer, gates } = setup({ loading: "gate" }, { load, dispose: vi.fn() });
    const web = (name: string) => ({
      kind: "web" as const,
      url: `https://a.example/${name}.pdf`,
      fileBytes: 1,
    });

    const renders = ["x", "y", "z"].map((name) => renderer.render(web(name), 1));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);

    gates[0]!(new Error("worker finished"));
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
    gates[1]!(new Error("worker finished"));
    await settle();
    gates[2]!(new Error("worker finished"));
    await Promise.all(renders);
  });

  it("keeps the renders of every renderer built for one plugin in one queue", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const stat = vi.fn(() => ({ ok: true as const, fingerprint: "stat:10:1" }));
    const runtime = (read: PdfRenderRuntime["read"]): PdfRenderRuntime => ({
      loadLibrary: async () => {
        throw new Error("no pdf.js");
      },
      createSurface: () => {
        throw new Error("no canvas");
      },
      stat,
      read,
    });
    const plugin = { app: {} } as unknown as CompositionContext;
    const first = createPdfPageRenderer(
      plugin,
      undefined,
      runtime(async () => {
        await held;
        return undefined;
      }),
    );
    const second = createPdfPageRenderer(
      plugin,
      undefined,
      runtime(async () => undefined),
    );
    const other = createPdfPageRenderer(
      { app: {} } as unknown as CompositionContext,
      undefined,
      runtime(async () => undefined),
    );

    const drawing = first.render(SOURCE, 1);
    await settle();
    const queued = second.render(SOURCE, 1);
    await other.render(SOURCE, 1);
    await settle();
    expect(stat).toHaveBeenCalledTimes(2);

    release();
    await Promise.all([drawing, queued]);
    expect(stat).toHaveBeenCalledTimes(3);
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
      const next = await renderer.render({ ...SOURCE, path: "Docs/other.pdf" }, 2);

      expect(stuck).toMatchObject({ ok: false, message: "The page took too long to render." });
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

  it("does not draw a document again once its render hit the deadline, but does after a user abort", async () => {
    const { renderer, opened, behaviour } = setup({ loading: "hang" });
    const draw = (path: string, page = 1, signal?: AbortSignal) =>
      renderer.render({ ...SOURCE, path }, page, signal ? { signal } : {});

    await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () => draw("Docs/a.pdf"));
    delete behaviour.loading;
    const again = await draw("Docs/a.pdf", 2);
    const other = await draw("Docs/b.pdf");

    expect(again).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "This PDF took too long to render earlier, so it is not drawn again.",
    });
    expect(other).toMatchObject({ ok: true });
    expect(opened).toHaveBeenCalledTimes(2);

    behaviour.loading = "hang";
    const controller = new AbortController();
    const pending = draw("Docs/c.pdf", 1, controller.signal);
    await settle();
    controller.abort();
    await pending;
    delete behaviour.loading;
    expect(await draw("Docs/c.pdf")).toMatchObject({ ok: true });
  });

  it("refuses new renders while three abandoned ones still run and recovers when one ends", async () => {
    const { renderer, opened, gates, behaviour } = setup({ loading: "gate" });
    const draw = (path: string) => renderer.render({ ...SOURCE, path }, 1);

    for (const path of ["Docs/1.pdf", "Docs/2.pdf", "Docs/3.pdf"]) {
      await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () => draw(path));
    }
    delete behaviour.loading;
    const refused = await draw("Docs/4.pdf");
    gates[0]!(new Error("worker finished"));
    await settle();
    const recovered = await draw("Docs/4.pdf");

    expect(refused).toEqual({
      ok: false,
      code: "page-render-failed",
      message: "Earlier renders are still being stopped; try again later.",
    });
    expect(opened).toHaveBeenCalledTimes(4);
    expect(recovered).toMatchObject({ ok: true });
  });

  it("remembers at most sixteen timed-out documents, the oldest forgotten first", async () => {
    const { renderer, opened, gates } = setup({ loading: "gate" });
    const draw = (index: number) => renderer.render({ ...SOURCE, path: `Docs/${index}.pdf` }, 1);

    for (let index = 0; index < 17; index += 1) {
      await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () => draw(index));
      gates.at(-1)!(new Error("worker finished"));
      await settle();
    }
    const second = await draw(1);
    expect(second).toMatchObject({ message: expect.stringContaining("not drawn again") });
    const newest = await draw(16);
    expect(newest).toMatchObject({ message: expect.stringContaining("not drawn again") });
    expect(opened).toHaveBeenCalledTimes(17);
    const oldest = await runPastDeadline(PDF_RENDER_LIMITS.timeoutMs, () => draw(0));

    expect(oldest).toMatchObject({ message: "The page took too long to render." });
    expect(opened).toHaveBeenCalledTimes(18);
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
