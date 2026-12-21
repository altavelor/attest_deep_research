import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { RagSource } from "@adapters/research-tools/index/RagSource";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { NoteToolService } from "@adapters/research-tools";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { createNoteTools, NOTE_PERMISSIONS } from "@adapters/research-tools/note/createNoteTools";
import type { ResearchRetriever } from "@application/contracts";
import { deliverPages, ImageDeliveryQueue } from "@application/research";
import { ToolManager } from "@application/tools/ToolManager";
import type { ExtractedChunk } from "@core/model";
import { MemoryContextFiles } from "../support/noteFakes";
import { fakePdfPages, pageFactsOf, pdfRun, PAGE_FINGERPRINT } from "../support/pdfPages";
import { fakePictureServices } from "../support/pictureServices";
import { pdfSource } from "../support/factories";
import { runTool } from "../support/indexedPages";

const SOURCE = { kind: "vault" as const, path: "Docs/scan.pdf", contentHash: PAGE_FINGERPRINT };
const reasons = ["text-gap" as const];

function entries(pages: number[]) {
  return pages.map((page) => ({ page, handle: `img_${page}`, reasons }));
}

describe("deliverPages", () => {
  it("fills perCall from untried pages within the room, skips pages in view and marks what was tried and not sent", async () => {
    const { renderer } = fakePdfPages(pageFactsOf(9), [3]);
    const { normalizer } = fakePictureServices();
    const queue = new ImageDeliveryQueue(5);
    const deps = { renderer, normalizer, queue, perCall: 4 };

    const first = await deliverPages(deps, SOURCE, entries([1, 2, 3, 4, 5, 6]));
    const again = await deliverPages(deps, SOURCE, entries([1, 2, 7]));

    expect(first.map((entry) => entry.delivered)).toEqual([true, true, false, true, true, false]);
    expect(first.map((entry) => entry.failed)).toEqual([false, false, true, false, false, false]);
    expect(renderer.render.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(again).toEqual([
      { page: 1, delivered: true, failed: false },
      { page: 2, delivered: true, failed: false },
      { page: 7, delivered: true, failed: false },
    ]);
    expect(queue.remaining).toBe(0);
    expect(queue.take()?.content).toContain("img_1: Page 1, text-gap");
    expect(renderer.render).toHaveBeenCalledWith(SOURCE, 1, { signal: undefined });
  });

  it("stops rendering once the run is cancelled", async () => {
    const { normalizer } = fakePictureServices();
    const controller = new AbortController();
    const { renderer } = fakePdfPages(pageFactsOf(5), [2]);
    renderer.render.mockImplementation(async (_source: unknown, page: number) => {
      if (page === 2) controller.abort();
      return page === 2
        ? { ok: false, code: "page-render-failed", message: "no" }
        : { ok: true, bytes: new Uint8Array([page]), format: "jpeg", width: 6, height: 8 };
    });
    const deps = { renderer, normalizer, perCall: 3, signal: controller.signal };

    const outcome = await deliverPages(
      { ...deps, queue: new ImageDeliveryQueue(5) },
      SOURCE,
      entries([1, 2, 3, 4]),
    );
    const before = renderer.render.mock.calls.length;
    await deliverPages({ ...deps, queue: new ImageDeliveryQueue(5) }, SOURCE, entries([5]));

    expect(renderer.render.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3]);
    expect(outcome.map((entry) => entry.delivered)).toEqual([true, false, true, false]);
    expect(renderer.render.mock.calls.length).toBe(before);
  });

  it("reports a page the queue refused by its byte limit as not delivered", async () => {
    const { renderer } = fakePdfPages(pageFactsOf(3));
    const { normalizer } = fakePictureServices();
    const queue = new ImageDeliveryQueue(5, 20);

    const outcome = await deliverPages(
      { renderer, normalizer, queue, perCall: 4 },
      SOURCE,
      entries([1, 2]),
    );

    expect(outcome).toEqual([
      { page: 1, delivered: true, failed: false },
      { page: 2, delivered: false, failed: true },
    ]);
  });
});

function noteTools(options: {
  chunks?: Record<string, ExtractedChunk[]>;
  facts?: ReturnType<typeof pageFactsOf>;
  failing?: number[];
  queue?: ImageDeliveryQueue;
  artifacts?: AnswerArtifactRegistry;
  signal?: AbortSignal;
}) {
  const artifacts = options.artifacts ?? new AnswerArtifactRegistry();
  const pdf = fakePdfPages(options.facts ?? pageFactsOf(6, [2, 5, 6]), options.failing);
  const files = new MemoryContextFiles({
    "Docs/scan.pdf": "",
    "Docs/blank.pdf": "",
    "Docs/note.md": "",
  });
  const extractor = {
    supports: (path: string) => path.endsWith(".pdf") || path.endsWith(".md"),
    extract: async ({ path }: { path: string }) => options.chunks?.[path] ?? [],
  };
  const service = new NoteToolService({ files, extractors: [extractor] });
  const tools = new ToolManager(
    createNoteTools(service, undefined, artifacts, {
      ...pdf,
      artifacts,
      run: pdfRun(),
      ...(options.queue
        ? { pictures: { normalizer: fakePictureServices().normalizer, queue: options.queue } }
        : {}),
    }),
    new Set([NOTE_PERMISSIONS.read]),
  );
  const read = async (path: string) =>
    (await tools.execute({ id: path, name: "read_note", arguments: { path } })) as {
      ok: true;
      value: Record<string, unknown>;
    };
  return { read, artifacts, ...pdf };
}

const textChunk = (page: number): ExtractedChunk => ({
  id: `c${page}`,
  source: pdfSource("Docs/scan.pdf", page),
  text: `Text of page ${page}.`,
  contentHash: `h${page}`,
});

const imageIdsOf = (value: Record<string, unknown>) =>
  (value.pagesNeedingPicture as Array<{ page: number }> | undefined)?.map((entry) => entry.page);

describe("read_note of a PDF", () => {
  it("lists the unreadable pages up to and including the last page read, sends the first ones, does not retry a failure and pins what it sent", async () => {
    const queue = new ImageDeliveryQueue(5);
    const artifacts = new AnswerArtifactRegistry();
    const { read, renderer } = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(3), textChunk(1)], "Docs/blank.pdf": [] },
      facts: pageFactsOf(6, [2, 3, 5, 6]),
      failing: [5],
      queue,
      artifacts,
    });

    const part = await read("Docs/scan.pdf");
    expect(part.value.pagesNeedingPicture).toEqual([
      { imageId: "img_1", page: 2, reasons: ["text-gap"], delivered: true },
      { imageId: "img_2", page: 3, reasons: ["text-gap"], delivered: true },
    ]);
    expect(part.value).not.toHaveProperty("omittedPages");
    expect(artifacts.resolve("img_1")?.vaultSource).toEqual({
      documentPath: "Docs/scan.pdf",
      locator: "render:2",
      contentHash: PAGE_FINGERPRINT,
    });

    const whole = await read("Docs/blank.pdf");
    expect(whole.value.pagesNeedingPicture).toEqual([
      { imageId: "img_3", page: 2, reasons: ["text-gap"], delivered: true },
      { imageId: "img_4", page: 3, reasons: ["text-gap"], delivered: true },
      { imageId: "img_5", page: 5, reasons: ["text-gap"], delivered: false },
      { imageId: "img_6", page: 6, reasons: ["text-gap"], delivered: true },
    ]);
    expect(whole.value.ok).toBe(true);
    expect(queue.remaining).toBe(0);
    const calls = renderer.render.mock.calls.length;
    const again = await read("Docs/blank.pdf");
    expect(again.value).not.toHaveProperty("pagesNeedingPicture");
    expect(again.value).not.toHaveProperty("omittedPages");

    artifacts.register(
      Array.from({ length: 60 }, (_, index) => ({
        id: `x${index}`,
        origin: "provider" as const,
        fullUrl: `https://example.com/${index}.png`,
        alt: "",
        sourceUrl: "https://example.com/",
        sourceLabel: "Example",
      })),
    );
    expect(artifacts.resolve("img_1")).toBeDefined();
    expect(artifacts.resolve("img_3")).toBeDefined();
    expect(artifacts.resolve("img_5")).toBeUndefined();
    expect(renderer.render.mock.calls.length).toBe(calls);
  });

  it("reaches the pages past the first listing on later reads, within the handle cap, and says how many were left out", async () => {
    const queue = new ImageDeliveryQueue(24);
    const { read, artifacts } = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(
        60,
        Array.from({ length: 60 }, (_, index) => index + 1),
      ),
      queue,
    });

    const reads = [];
    for (let index = 0; index < 7; index += 1) reads.push((await read("Docs/blank.pdf")).value);

    expect(reads.slice(0, 6).map(imageIdsOf)).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
      [5, 6, 7, 8, 9, 10, 11, 12],
      [9, 10, 11, 12, 13, 14, 15, 16],
      [13, 14, 15, 16, 17, 18, 19, 20],
      [17, 18, 19, 20, 21, 22, 23, 24],
      [21, 22, 23, 24],
    ]);
    expect(reads.slice(0, 6).map((value) => value.omittedPages)).toEqual([52, 48, 44, 40, 36, 36]);
    expect((reads[1]!.pagesNeedingPicture as unknown[])[0]).toMatchObject({
      imageId: "img_5",
      delivered: true,
    });
    expect(reads[6]).toEqual(expect.objectContaining({ omittedPages: 36 }));
    expect(reads[6]).not.toHaveProperty("pagesNeedingPicture");
    expect(queue.remaining).toBe(0);
    expect(artifacts.resolve("img_25")).toBeUndefined();
  });

  it("does not count pages that failed to render against the handle cap", async () => {
    const queue = new ImageDeliveryQueue(24);
    const made = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(
        60,
        Array.from({ length: 60 }, (_, index) => index + 1),
      ),
      failing: [1, 2, 3, 4],
      queue,
    });

    for (let index = 0; index < 12 && queue.remaining > 0; index += 1) {
      await made.read("Docs/blank.pdf");
    }

    expect(queue.remaining).toBe(0);
    const rendered = made.renderer.render.mock.calls.map(([, page]) => page as number);
    expect([1, 2, 3, 4].map((page) => rendered.filter((entry) => entry === page).length)).toEqual([
      1, 1, 1, 1,
    ]);
  });

  it("stops trying new pages once a run has failed a bounded number of them", async () => {
    const all = Array.from({ length: 60 }, (_, index) => index + 1);
    const made = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(60, all),
      failing: all,
      queue: new ImageDeliveryQueue(24),
    });

    for (let index = 0; index < 10; index += 1) await made.read("Docs/blank.pdf");

    expect(made.renderer.render).toHaveBeenCalledTimes(48);
  });

  it("gives a page of a changed file a new handle and skips a page when no handle can be registered", async () => {
    const queue = new ImageDeliveryQueue(8);
    const artifacts = new AnswerArtifactRegistry();
    const made = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(2, [1]),
      queue,
      artifacts,
    });

    const first = await made.read("Docs/blank.pdf");
    (made.inspector.inspect as ReturnType<typeof vi.fn>).mockResolvedValue({
      pages: 2,
      facts: pageFactsOf(2, [1]),
      contentHash: "stat:100:2",
    });
    const second = await made.read("Docs/blank.pdf");
    expect(first.value.pagesNeedingPicture).toMatchObject([{ imageId: "img_1" }]);
    expect(second.value.pagesNeedingPicture).toMatchObject([{ imageId: "img_2", delivered: true }]);
    expect(artifacts.resolve("img_1")?.vaultSource?.contentHash).toBe(PAGE_FINGERPRINT);

    const crowded = new AnswerArtifactRegistry();
    for (let index = 0; index < 60; index += 1) {
      crowded.register([
        {
          id: `p${index}`,
          origin: "provider",
          fullUrl: `https://example.com/${index}.png`,
          alt: "",
          sourceUrl: "https://example.com/",
          sourceLabel: "Example",
        },
      ]);
      crowded.pin(`img_${index + 1}`);
    }
    const full = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(2, [1]),
      queue: new ImageDeliveryQueue(8),
      artifacts: crowded,
    });
    const refused = await full.read("Docs/blank.pdf");
    expect(refused.value).not.toHaveProperty("pagesNeedingPicture");
    expect(refused.value.omittedPages).toBe(1);
    expect(full.renderer.render).not.toHaveBeenCalled();
  });

  it("lists nothing more once the run has no picture left and leaves a note that is not a PDF alone", async () => {
    const queue = new ImageDeliveryQueue(1);
    const made = noteTools({
      chunks: { "Docs/blank.pdf": [] },
      facts: pageFactsOf(5, [1, 2, 3, 4, 5]),
      queue,
    });

    const first = (await made.read("Docs/blank.pdf")).value;
    const second = (await made.read("Docs/blank.pdf")).value;
    const note = (await made.read("Docs/note.md")).value;

    expect(imageIdsOf(first)).toEqual([1, 2, 3, 4, 5]);
    expect(second).not.toHaveProperty("pagesNeedingPicture");
    expect(second.omittedPages).toBe(4);
    expect(made.artifacts.resolve("img_6")).toBeUndefined();
    expect(note).not.toHaveProperty("omittedPages");
    expect(made.inspector.inspect).toHaveBeenCalledTimes(2);
  });

  it("lists page numbers only without pictures, counts the rest and leaves other reads as they were", async () => {
    const withPages = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(1)], "Docs/blank.pdf": [] },
      facts: pageFactsOf(12, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    });
    const clean = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(1)] },
      facts: pageFactsOf(3),
    });

    const blank = (await withPages.read("Docs/blank.pdf")).value;
    expect(blank.pagesWithoutPicture).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(blank.omittedPages).toBe(2);
    expect((await withPages.read("Docs/scan.pdf")).value).not.toHaveProperty("pagesWithoutPicture");
    const short = noteTools({ chunks: { "Docs/blank.pdf": [] }, facts: pageFactsOf(3, [2]) });
    const listed = (await short.read("Docs/blank.pdf")).value;
    expect(listed.pagesWithoutPicture).toEqual([2]);
    expect(listed).not.toHaveProperty("omittedPages");
    expect(withPages.renderer.render).not.toHaveBeenCalled();
    const plain = (await clean.read("Docs/scan.pdf")).value;
    for (const key of ["pagesNeedingPicture", "pagesWithoutPicture", "omittedPages"]) {
      expect(plain).not.toHaveProperty(key);
    }
  });

  it("adds nothing for a cancelled read and renders nothing when the run is cancelled while inspecting", async () => {
    const queue = new ImageDeliveryQueue(4);
    const artifacts = new AnswerArtifactRegistry();
    const controller = new AbortController();
    const pdf = fakePdfPages(pageFactsOf(2, [1]));
    pdf.inspector.inspect = async () => {
      controller.abort();
      return { pages: 2, facts: pageFactsOf(2, [1]), contentHash: PAGE_FINGERPRINT };
    };
    const { listPdfPages } = await import("@adapters/research-tools/media/pdfPageListing");
    const deps = {
      ...pdf,
      artifacts,
      run: pdfRun(),
      pictures: { normalizer: fakePictureServices().normalizer, queue },
    };

    const early = await listPdfPages(deps, "Docs/blank.pdf", undefined, AbortSignal.abort());
    const during = await listPdfPages(deps, "Docs/blank.pdf", undefined, controller.signal);

    expect(early).toEqual({});
    expect(during).toEqual({});
    expect(pdf.renderer.render).not.toHaveBeenCalled();
    expect(artifacts.hasCandidates()).toBe(false);
  });
});

describe("the page listing in a research toolset", () => {
  it("is wired for the main run only, with pictures when the model can see", async () => {
    const run = async (extra: Record<string, unknown>) => {
      const pdf = fakePdfPages(pageFactsOf(3, [2]));
      const created = createResearchToolRegistry({
        availability: {
          searchMode: "indexOnly",
          noteAccess: true,
          activeFileAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: false,
          noteMutationAccess: false,
        },
        noteTools: new NoteToolService({
          files: new MemoryContextFiles({ "Docs/blank.pdf": "" }),
          extractors: [{ supports: () => true, extract: async () => [] }],
        }),
        pdfPages: pdf,
        ...extra,
      });
      const result = await created.tools.execute({
        id: "c",
        name: "read_note",
        arguments: { path: "Docs/blank.pdf" },
      });
      return (result as { value: Record<string, unknown> }).value;
    };
    const images = {
      ...fakePictureServices(),
      queue: new ImageDeliveryQueue(4),
    };

    expect((await run({})).pagesWithoutPicture).toEqual([2]);
    expect(await run({ answerMedia: false })).not.toHaveProperty("pagesWithoutPicture");
    expect((await run({ images })).pagesNeedingPicture).toMatchObject([{ page: 2 }]);
  });
});

describe("index readers over a PDF", () => {
  it("add the unreadable pages of the first PDF read, up to its last page read", async () => {
    const queue = new ImageDeliveryQueue(4);
    const artifacts = new AnswerArtifactRegistry();
    const pdf = fakePdfPages(pageFactsOf(5, [1, 2, 3, 4]));
    const chunk = (path: string, page: number) => ({
      chunkId: `${path}#${page}`,
      sourcePath: path,
      chunkIndex: page,
      text: `Page ${page} text.`,
      charCount: 12,
      truncated: false,
      source: pdfSource(path, page),
      contentHash: `h${page}`,
    });
    const read = {
      chunks: [chunk("Docs/a.pdf", 3), chunk("Docs/a.pdf", 2), chunk("Docs/b.pdf", 1)],
    };
    const tools = new RagSource({
      retriever: { readIndexChunk: async () => read } as unknown as ResearchRetriever,
      evidence: new ResearchEvidenceRegistry(),
      artifacts,
      pdfPages: {
        ...pdf,
        artifacts,
        run: pdfRun(),
        pictures: { normalizer: fakePictureServices().normalizer, queue },
      },
    }).tools();

    const result = await runTool(tools, "read_index_chunk", { chunkId: "Docs/a.pdf#2" });

    expect(result.value.pagesNeedingPicture).toEqual([
      { imageId: "img_1", page: 1, reasons: ["text-gap"], delivered: true },
      { imageId: "img_2", page: 2, reasons: ["text-gap"], delivered: true },
      { imageId: "img_3", page: 3, reasons: ["text-gap"], delivered: true },
    ]);
    expect(pdf.inspector.inspect).toHaveBeenCalledTimes(1);
    expect(pdf.inspector.inspect).toHaveBeenCalledWith("Docs/a.pdf", expect.anything());
  });
});
