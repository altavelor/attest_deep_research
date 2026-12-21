import { describe, expect, it } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { RagSource } from "@adapters/research-tools/index/RagSource";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { NoteToolService } from "@adapters/research-tools";
import { createNoteTools, NOTE_PERMISSIONS } from "@adapters/research-tools/note/createNoteTools";
import type { ResearchRetriever } from "@application/contracts";
import { deliverPages, ImageDeliveryQueue } from "@application/research";
import { ToolManager } from "@application/tools/ToolManager";
import type { ExtractedChunk } from "@core/model";
import { MemoryContextFiles } from "../support/noteFakes";
import { fakePdfPages, pageFactsOf, PAGE_FINGERPRINT } from "../support/pdfPages";
import { fakePictureServices } from "../support/pictureServices";
import { pdfSource } from "../support/factories";
import { runTool } from "../support/indexedPages";

const SOURCE = { kind: "vault" as const, path: "Docs/scan.pdf", contentHash: PAGE_FINGERPRINT };
const reasons = ["text-gap" as const];

function entries(pages: number[]) {
  return pages.map((page) => ({ page, handle: `img_${page}`, reasons }));
}

describe("deliverPages", () => {
  it("renders at most perCall pages within the room left, skips pages in view and marks failures", async () => {
    const { renderer } = fakePdfPages(pageFactsOf(9), [3]);
    const { normalizer } = fakePictureServices();
    const queue = new ImageDeliveryQueue(5);
    const deps = { renderer, normalizer, queue, perCall: 4 };

    const first = await deliverPages(deps, SOURCE, entries([1, 2, 3, 4, 5, 6]));
    const again = await deliverPages(deps, SOURCE, entries([1, 2, 7]));

    expect(first.map((entry) => entry.delivered)).toEqual([true, true, false, true, false, false]);
    expect(renderer.render.mock.calls.map(([, page]) => page)).toEqual([1, 2, 3, 4, 7]);
    expect(again).toEqual([
      { page: 1, delivered: true },
      { page: 2, delivered: true },
      { page: 7, delivered: true },
    ]);
    expect(queue.remaining).toBe(1);
    expect(queue.take()?.content).toContain("img_1: Page 1, text-gap");
    expect(renderer.render).toHaveBeenCalledWith(SOURCE, 1, { signal: undefined });
  });
});

function noteTools(options: {
  chunks?: Record<string, ExtractedChunk[]>;
  facts?: ReturnType<typeof pageFactsOf>;
  failing?: number[];
  pictures?: { queue: ImageDeliveryQueue };
}) {
  const artifacts = new AnswerArtifactRegistry();
  const pdf = fakePdfPages(options.facts ?? pageFactsOf(6, [2, 5, 6]), options.failing);
  const files = new MemoryContextFiles({ "Docs/scan.pdf": "", "Docs/blank.pdf": "" });
  const extractor = {
    supports: (path: string) => path.endsWith(".pdf"),
    extract: async ({ path }: { path: string }) => options.chunks?.[path] ?? [],
  };
  const service = new NoteToolService({ files, extractors: [extractor] });
  const tools = new ToolManager(
    createNoteTools(service, undefined, artifacts, {
      ...pdf,
      artifacts,
      ...(options.pictures
        ? { pictures: { normalizer: fakePictureServices().normalizer, ...options.pictures } }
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

describe("read_note of a PDF", () => {
  it("lists the unreadable pages up to the last page read, sends the first ones and pins what it sent", async () => {
    const queue = new ImageDeliveryQueue(3);
    const { read, artifacts, renderer } = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(1), textChunk(3)], "Docs/blank.pdf": [] },
      facts: pageFactsOf(6, [2, 5, 6]),
      failing: [5],
      pictures: { queue },
    });

    const part = await read("Docs/scan.pdf");
    expect(part.value.pagesNeedingPicture).toEqual([
      { imageId: "img_1", page: 2, reasons: ["text-gap"], delivered: true },
    ]);
    expect(artifacts.resolve("img_1")?.vaultSource).toEqual({
      documentPath: "Docs/scan.pdf",
      locator: "render:2",
      contentHash: PAGE_FINGERPRINT,
    });

    const whole = await read("Docs/blank.pdf");
    expect(whole.value.pagesNeedingPicture).toEqual([
      { imageId: "img_2", page: 2, reasons: ["text-gap"], delivered: true },
      { imageId: "img_3", page: 5, reasons: ["text-gap"], delivered: false },
      { imageId: "img_4", page: 6, reasons: ["text-gap"], delivered: false },
    ]);
    expect(whole.value.ok).toBe(true);
    expect(renderer.render).toHaveBeenCalledTimes(3);
    expect(queue.remaining).toBe(1);
  });

  it("lists page numbers only without pictures and leaves other reads exactly as they were", async () => {
    const withPages = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(1)], "Docs/blank.pdf": [] },
      facts: pageFactsOf(6, [2, 5]),
    });
    const clean = noteTools({
      chunks: { "Docs/scan.pdf": [textChunk(1)] },
      facts: pageFactsOf(3),
    });

    expect((await withPages.read("Docs/blank.pdf")).value.pagesWithoutPicture).toEqual([2, 5]);
    expect((await withPages.read("Docs/scan.pdf")).value).not.toHaveProperty("pagesWithoutPicture");
    expect(withPages.renderer.render).not.toHaveBeenCalled();
    const plain = (await clean.read("Docs/scan.pdf")).value;
    expect(Object.keys(plain)).not.toContain("pagesNeedingPicture");
    expect(Object.keys(plain)).not.toContain("pagesWithoutPicture");
  });
});

describe("index readers over a PDF", () => {
  it("add the unreadable pages of the document read, up to the page read", async () => {
    const queue = new ImageDeliveryQueue(4);
    const artifacts = new AnswerArtifactRegistry();
    const pdf = fakePdfPages(pageFactsOf(5, [1, 2, 4]));
    const chunk = (page: number) => ({
      chunkId: `Docs/scan.pdf#${page}`,
      sourcePath: "Docs/scan.pdf",
      chunkIndex: page,
      text: `Page ${page} text.`,
      charCount: 12,
      truncated: false,
      source: pdfSource("Docs/scan.pdf", page),
      contentHash: `h${page}`,
    });
    const read = { chunks: [chunk(2), chunk(3)] };
    const tools = new RagSource({
      retriever: { readIndexChunk: async () => read } as unknown as ResearchRetriever,
      evidence: new ResearchEvidenceRegistry(),
      artifacts,
      pdfPages: {
        ...pdf,
        artifacts,
        pictures: { normalizer: fakePictureServices().normalizer, queue },
      },
    }).tools();

    const result = await runTool(tools, "read_index_chunk", { chunkId: "Docs/scan.pdf#2" });

    expect(result.value.pagesNeedingPicture).toEqual([
      { imageId: "img_1", page: 1, reasons: ["text-gap"], delivered: true },
      { imageId: "img_2", page: 2, reasons: ["text-gap"], delivered: true },
    ]);
  });
});
