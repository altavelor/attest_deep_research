import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { listWebPdfPages } from "@adapters/research-tools/media/pdfPageListing";
import { pdfPagesOfRange } from "@adapters/research-tools/web/pagePdfListing";
import { FindInPagesTool, ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { WebFetchResearchTool } from "@adapters/research-tools/web/WebFetchResearchTool";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { ImageDeliveryQueue } from "@application/research";
import type { SearchProvider, WebPageFetchOptions } from "@application/ports";
import { executeTool, type Tool } from "@core/agent";
import type { PdfPageInfo } from "@core/chat/chatWebPage";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { fakePdfPages, pageFactsOf, pdfRun } from "../support/pdfPages";
import { fakePictureServices } from "../support/pictureServices";

const URL = "https://docs.example.com/report.pdf";
const TEXT = [
  "[page 1]\nAlpha one.",
  "[page 2]\nBeta two.",
  "[page 3]\nGamma three.",
  "[page 4]\nDelta four.",
].join("\n\n");
const PDF: PdfPageInfo = {
  pages: 4,
  fileBytes: 900,
  flagged: [
    { page: 2, reasons: ["text-gap"] },
    { page: 3, reasons: ["large-image"] },
    { page: 4, reasons: ["garbled-text"] },
  ],
};
const page = (pdf: PdfPageInfo | undefined = PDF) => ({ url: URL, title: "Report", pdf });

function setup(options: { pictures?: boolean; failing?: number[]; room?: number } = {}) {
  const artifacts = new AnswerArtifactRegistry();
  const { renderer } = fakePdfPages(pageFactsOf(4), options.failing);
  const queue = new ImageDeliveryQueue(options.room ?? 12);
  const deps = {
    renderer,
    artifacts,
    run: pdfRun(),
    ...(options.pictures === false
      ? {}
      : { pictures: { normalizer: fakePictureServices().normalizer, queue } }),
  };
  return { deps, artifacts, renderer, queue };
}

describe("web PDF page listing", () => {
  it("lists the flagged pages of the range, sends them and lists a changed file again with new handles", async () => {
    const { deps, artifacts, renderer, queue } = setup();

    const listing = await listWebPdfPages(deps, page(), { first: 2, last: 3 });

    expect(listing.pagesNeedingPicture).toEqual([
      {
        imageId: expect.stringMatching(/^img_\d+$/),
        page: 2,
        reasons: ["text-gap"],
        delivered: true,
      },
      {
        imageId: expect.stringMatching(/^img_\d+$/),
        page: 3,
        reasons: ["large-image"],
        delivered: true,
      },
    ]);
    expect(renderer.render.mock.calls.map(([source, number]) => [source, number])).toEqual([
      [{ kind: "web", url: URL, fileBytes: 900 }, 2],
      [{ kind: "web", url: URL, fileBytes: 900 }, 3],
    ]);
    const first = listing.pagesNeedingPicture![0]!.imageId;
    expect(artifacts.resolve(first)?.pageRender).toEqual({ url: URL, fileBytes: 900, page: 2 });
    expect(queue.take()?.content).toContain(`${first}: Page 2, text-gap`);
    expect(await listWebPdfPages(deps, page(), { first: 2, last: 3 })).toEqual({});

    const changed = await listWebPdfPages(deps, page({ ...PDF, fileBytes: 901 }), {
      first: 2,
      last: 2,
    });
    expect(changed.pagesNeedingPicture).toEqual([
      {
        imageId: expect.stringMatching(/^img_\d+$/),
        page: 2,
        reasons: ["text-gap"],
        delivered: true,
      },
    ]);
    expect(changed.pagesNeedingPicture?.[0]?.imageId).not.toBe(first);
    expect(await listWebPdfPages(deps, { url: URL, title: "Report" }, undefined)).toEqual({});
  });

  it("keeps a page that failed to render from being tried again and says what was left for a later read", async () => {
    const { deps } = setup({ failing: [3], room: 2 });

    const listing = await listWebPdfPages(deps, page(), undefined);

    expect(
      listing.pagesNeedingPicture?.map(({ page: number, delivered }) => [number, delivered]),
    ).toEqual([
      [2, true],
      [3, false],
      [4, true],
    ]);
    expect(await listWebPdfPages(deps, page(), undefined)).toEqual({});

    const full = setup({ room: 1 });
    await listWebPdfPages(full.deps, page(), { first: 2, last: 2 });
    expect(await listWebPdfPages(full.deps, page(), { first: 3, last: 4 })).toEqual({
      omittedPages: 2,
    });
  });

  it("lists the pages without text before the first marker and after the last one when the whole text is read", async () => {
    const text = "[page 2]\nBeta two.\n\n[page 3]\nGamma three.";
    const blanks: PdfPageInfo = {
      pages: 4,
      fileBytes: 900,
      flagged: [
        { page: 1, reasons: ["text-gap"] },
        { page: 4, reasons: ["text-gap"] },
      ],
    };
    const { deps } = setup();

    const range = pdfPagesOfRange(text, 0, text.length, blanks);
    const listing = await listWebPdfPages(deps, page(blanks), range);

    expect(listing.pagesNeedingPicture?.map(({ page: number }) => number)).toEqual([1, 4]);
  });

  it("lists page numbers only when no picture can be sent and renders nothing", async () => {
    const { deps, renderer } = setup({ pictures: false });

    expect(await listWebPdfPages(deps, page(), { first: 3, last: 4 })).toEqual({
      pagesWithoutPicture: [3, 4],
    });
    expect(renderer.render).not.toHaveBeenCalled();

    const plain = setup();
    const unshowable = { ...page(), url: "http://docs.example.com/report.pdf" };
    expect(await listWebPdfPages(plain.deps, unshowable, { first: 2, last: 2 })).toEqual({
      pagesWithoutPicture: [2],
    });
    expect(plain.renderer.render).not.toHaveBeenCalled();
  });
});

describe("the pages a text range covers", () => {
  it("reads the page markers, and lists a document without text whole", () => {
    const at = (needle: string) => TEXT.indexOf(needle);
    expect(pdfPagesOfRange(TEXT, at("Beta"), at("Gamma") + 3, PDF)).toEqual({ first: 2, last: 3 });
    expect(pdfPagesOfRange(TEXT, at("Beta"), at("Beta") + 1, PDF)).toEqual({ first: 2, last: 2 });
    expect(pdfPagesOfRange(TEXT, 0, TEXT.length, { ...PDF, noText: true })).toBeUndefined();
    expect(pdfPagesOfRange("plain text", 0, 5, PDF)).toEqual({ first: 1, last: 1 });
    expect(pdfPagesOfRange(TEXT, at("Beta"), at("[page 3]"), PDF)).toEqual({ first: 2, last: 2 });
  });
});

function tools(content: string, pdf: PdfPageInfo | undefined, fetchOptions: WebPageFetchOptions[]) {
  const webPages = fakeChatWebPages();
  const evidence = new ResearchEvidenceRegistry();
  const provider: SearchProvider = {
    search: vi.fn(),
    fetchPage: async (url, options) => {
      fetchOptions.push(options ?? {});
      return {
        ok: true as const,
        url,
        finalUrl: url,
        content,
        contentType: "application/pdf",
        bytes: 900,
        truncated: false,
        redirects: [url],
        ...(pdf ? { pdf } : {}),
      };
    },
  };
  const { deps: pdfPages } = setup();
  const deps = {
    provider,
    evidence,
    webPages,
    pdfPages,
    pdfFetch: { maxBytes: 5_000, acceptNoText: true },
  };
  const call = (tool: Tool, name: string, args: object) =>
    executeTool(tool, { id: "call", name, arguments: args as Record<string, unknown> });
  return { deps, evidence, webPages, call };
}

describe("PDF pages in the results of web page tools", () => {
  it("passes the PDF limits to the download, stores the facts and lists the flagged pages the text returned covers", async () => {
    const fetchOptions: WebPageFetchOptions[] = [];
    const { deps, evidence, webPages, call } = tools(TEXT, PDF, fetchOptions);
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: URL, title: "Report", snippet: "", rank: 1 },
      { callId: "s", query: "q" },
    );

    const fetched = await call(new WebFetchResearchTool(deps), "fetch_web_page", {
      resultIds: [resultId],
    });

    expect(fetchOptions[0]).toMatchObject({ maxPdfResponseBytes: 5_000, acceptNoText: true });
    expect((await webPages.get(evidenceId))?.pdf).toEqual(PDF);
    const [entry] = (fetched as { value: { pages: Array<Record<string, unknown>> } }).value.pages;
    expect((entry!.pagesNeedingPicture as Array<{ page: number }>).map(({ page: n }) => n)).toEqual(
      [2, 3, 4],
    );

    const again = await call(new ReadPageRangeTool(deps), "read_page_range", {
      resultId,
      offset: 0,
      length: 200,
    });
    expect((again as { value: object }).value).not.toHaveProperty("pagesNeedingPicture");
  });

  it("lists the pages a read range or a found passage covers, with the page markers as the guide", async () => {
    const { deps, evidence, webPages, call } = tools(TEXT, PDF, []);
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: URL, title: "Report", snippet: "", rank: 1 },
      { callId: "s", query: "q" },
    );
    await webPages.save({
      evidenceId,
      url: URL,
      finalUrl: URL,
      title: "Report",
      snippet: "",
      contentType: "application/pdf",
      version: "v",
      truncated: false,
      status: "read",
      pdf: PDF,
      text: TEXT,
    });
    const pagesOf = (result: unknown) =>
      (
        (result as { value: { pagesNeedingPicture?: Array<{ page: number }> } }).value
          .pagesNeedingPicture ?? []
      ).map(({ page: number }) => number);

    const range = await call(new ReadPageRangeTool(deps), "read_page_range", {
      resultId,
      offset: TEXT.indexOf("Gamma"),
      length: 200,
    });
    const found = await call(new FindInPagesTool(deps), "find_in_pages", {
      query: "Beta two",
      mode: "literal",
    });

    expect(pagesOf(range)).toEqual([3, 4]);
    expect(pagesOf(found)).toEqual([2]);
  });

  it("adds nothing for a page that is not a PDF with flagged pages", async () => {
    const { deps, evidence, call } = tools("Plain text.", undefined, []);
    const { resultId } = evidence.registerWebResult(
      { url: "https://example.com/a", title: "A", snippet: "", rank: 1 },
      { callId: "s", query: "q" },
    );

    const fetched = await call(new WebFetchResearchTool(deps), "fetch_web_page", {
      resultIds: [resultId],
    });

    const [entry] = (fetched as { value: { pages: Array<Record<string, unknown>> } }).value.pages;
    expect(entry).not.toHaveProperty("pagesNeedingPicture");
    expect(entry).not.toHaveProperty("pagesWithoutPicture");
  });
});
