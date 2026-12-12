import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { PresentBlockTool } from "@adapters/research-tools/media/BlockTool";
import { PresentChartTool } from "@adapters/research-tools/media/ChartTool";
import {
  ImageSearchTool,
  PresentImageGalleryTool,
  PRESENTATION_NOTE,
} from "@adapters/research-tools/media/MediaTools";
import { ARTIFACT_LIMITS, type ImageCandidate } from "@core/media";
import type { ImageSearchSource } from "@application/ports";
import { findWebSourceDescriptor, WIKIMEDIA_COMMONS_SOURCE_ID } from "@core/web";

const candidate = (id: string, overrides: Partial<ImageCandidate> = {}): ImageCandidate => ({
  id,
  origin: "provider",
  fullUrl: `https://example.com/${id}.png`,
  alt: `Alt ${id}`,
  sourceUrl: `https://example.com/page/${id}`,
  sourceLabel: "Example",
  ...overrides,
});

function fakeSource(results: ImageCandidate[] | Error): ImageSearchSource {
  return {
    descriptor: findWebSourceDescriptor(WIKIMEDIA_COMMONS_SOURCE_ID)!,
    searchImages: vi.fn().mockImplementation(async () => {
      if (results instanceof Error) throw results;
      return results;
    }),
  };
}

async function run<T>(tool: { execute(input: any, context: any): Promise<T> }, input: unknown) {
  return tool.execute(input as never, {} as never);
}

describe("search_images", () => {
  it("registers candidates and returns opaque handles instead of urls", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource([candidate("a"), candidate("b")])] },
      artifacts,
    });
    const result = (await run(tool, { query: "cats", limit: 6 })) as any;
    expect(result.ok).toBe(true);
    expect(result.value.images.map((image: any) => image.imageId)).toEqual(["img_1", "img_2"]);
    expect(JSON.stringify(result.value.images)).not.toContain("https://example.com/a.png");
    expect(artifacts.resolve("img_1")?.id).toBe("a");
  });

  it("reports the failing provider while still returning the working one", async () => {
    const tool = new ImageSearchTool({
      registry: {
        enabledImageSources: () => [fakeSource(new Error("boom")), fakeSource([candidate("c")])],
      },
      artifacts: new AnswerArtifactRegistry(),
    });
    const result = (await run(tool, { query: "cats", limit: 6 })) as any;
    expect(result.ok).toBe(true);
    expect(result.value.diagnostics.resultCount).toBe(1);
    expect(result.value.diagnostics.failedSources).toEqual(["Wikimedia Commons"]);
  });

  it("passes the cancellation signal to providers and stops on abort", async () => {
    const controller = new AbortController();
    const source = fakeSource([candidate("a")]);
    const documentCandidates = vi.fn().mockReturnValue([]);
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [source] },
      artifacts: new AnswerArtifactRegistry(),
      documentCandidates,
    });

    const result = (await tool.execute(
      { query: "cats", limit: 6 } as never,
      {
        signal: controller.signal,
      } as never,
    )) as any;

    expect(result.ok).toBe(true);
    expect(documentCandidates).toHaveBeenCalledWith({ query: "cats", signal: controller.signal });
    expect((source.searchImages as any).mock.calls[0]![1]).toMatchObject({
      signal: controller.signal,
    });
  });

  it("tells the candidate provider which documents the run already read", async () => {
    const documentCandidates = vi.fn().mockReturnValue([]);
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource([candidate("a")])] },
      artifacts: new AnswerArtifactRegistry(),
      documentCandidates,
      readDocumentPaths: () => ["Reports/annual.pdf"],
    });

    await run(tool, { query: "climate", limit: 6 });

    expect(documentCandidates).toHaveBeenCalledWith({
      query: "climate",
      readPaths: ["Reports/annual.pdf"],
    });
  });

  it("fails fast when the run was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const source = fakeSource([candidate("a")]);
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [source] },
      artifacts: new AnswerArtifactRegistry(),
    });

    const result = (await tool.execute(
      { query: "cats", limit: 6 } as never,
      {
        signal: controller.signal,
      } as never,
    )) as any;

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("image-search-cancelled");
    expect(source.searchImages).not.toHaveBeenCalled();
  });

  it("includes candidates from documents already read in the run", async () => {
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [] },
      artifacts: new AnswerArtifactRegistry(),
      documentCandidates: () => [
        candidate("doc", {
          origin: "document",
          fullUrl: undefined,
          vaultSource: { documentPath: "docs/a.pdf", locator: "page:1:0" },
          sourceUrl: "docs/a.pdf",
        }),
      ],
    });
    const result = (await run(tool, { query: "figure", limit: 6 })) as any;
    expect(result.value.diagnostics.sourcesQueried).toEqual(["vault documents"]);
  });

  it("reports that no image resource is enabled instead of a bare no-match", async () => {
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [] },
      artifacts: new AnswerArtifactRegistry(),
    });
    const result = (await run(tool, { query: "cats", limit: 6 })) as any;
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("no-image-sources");
  });

  it("distinguishes a broken provider from a genuine no-match", async () => {
    const failing = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource(new Error("boom"))] },
      artifacts: new AnswerArtifactRegistry(),
    });
    const failed = (await run(failing, { query: "cats", limit: 6 })) as any;
    expect(failed.error.code).toBe("image-search-failed");
    expect(failed.error.retryable).toBe(true);

    const empty = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource([])] },
      artifacts: new AnswerArtifactRegistry(),
    });
    const noMatch = (await run(empty, { query: "cats", limit: 6 })) as any;
    expect(noMatch.error.code).toBe("no-image-candidates");
    expect(noMatch.error.message).toMatch(/two or three concrete subject words/);
  });

  it("broadens the query when the literal one matches nothing", async () => {
    const source = fakeSource([]);
    (source.searchImages as any).mockImplementation(async (query: string) =>
      query === "солнечной системы планеты" ? [candidate("a")] : [],
    );
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [source] },
      artifacts: new AnswerArtifactRegistry(),
    });
    const result = (await run(tool, { query: "схема солнечной системы планеты", limit: 6 })) as any;
    expect(result.ok).toBe(true);
    expect(result.value.diagnostics.effectiveQuery).toBe("солнечной системы планеты");
  });

  it("surfaces images from pages already fetched in this run", async () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register([candidate("page-1", { origin: "page" })]);
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource([])] },
      artifacts,
    });
    const result = (await run(tool, { query: "solar system", limit: 6 })) as any;
    expect(result.ok).toBe(true);
    expect(result.value.images).toHaveLength(1);
    expect(result.value.images[0].origin).toBe("page");
    expect(result.value.diagnostics.sourcesQueried).toContain("fetched pages");
  });
});

describe("present_image_gallery", () => {
  function toolWith(registered: ImageCandidate[]) {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register(registered);
    return { artifacts, tool: new PresentImageGalleryTool({ artifacts }) };
  }

  it("builds a gallery from run handles", async () => {
    const { artifacts, tool } = toolWith([candidate("a"), candidate("b")]);
    const parsed = tool.parseInput({ imageIds: ["img_1", "img_2"], title: "Examples" });
    expect(parsed.ok).toBe(true);
    const result = (await run(tool, (parsed as any).value)) as any;
    expect(result).toMatchObject({ ok: true, value: { note: PRESENTATION_NOTE } });
    const snapshot = artifacts.snapshot()!;
    expect(snapshot[0]).toMatchObject({ type: "image-gallery", title: "Examples" });
    expect((snapshot[0] as any).images).toHaveLength(2);
  });

  it.each([
    [{ imageIds: [] }, "invalid-image-ids"],
    [
      { imageIds: Array.from({ length: ARTIFACT_LIMITS.galleryImages + 1 }, (_, i) => `img_${i}`) },
      "too-many-images",
    ],
    [{ imageIds: ["https://example.com/a.png"], extra: 1 }, "unknown-property"],
  ])("rejects invalid arguments (%#)", (input, code) => {
    const { tool } = toolWith([candidate("a")]);
    const parsed = tool.parseInput(input as Record<string, unknown>);
    expect(parsed.ok).toBe(false);
    expect((parsed as any).error.code).toBe(code);
  });

  it("refuses handles that were not discovered in this run", async () => {
    const { artifacts, tool } = toolWith([candidate("a")]);
    const result = (await run(tool, { imageIds: ["img_99"] })) as any;
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("unknown-image-id");
    expect(artifacts.snapshot()).toBeUndefined();
  });

  it("deduplicates repeated handles", () => {
    const { tool } = toolWith([candidate("a")]);
    const parsed = tool.parseInput({ imageIds: ["img_1", "img_1"] });
    expect((parsed as any).value.imageIds).toEqual(["img_1"]);
  });
});

describe("present_chart", () => {
  it("accepts chart data and stores a chart artifact", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new PresentChartTool({ artifacts });
    const parsed = tool.parseInput({
      title: "Revenue",
      subtitle: "Million",
      chartType: "bar",
      highlight: "Q1",
      series: [{ name: "2026", points: [{ x: "Q1", y: 4 }] }],
      requested: true,
    });
    expect(parsed.ok).toBe(true);
    const result = (await run(tool, (parsed as any).value)) as any;
    expect(result).toMatchObject({ ok: true, value: { note: PRESENTATION_NOTE } });
    expect(artifacts.snapshot()![0]).toMatchObject({
      type: "chart",
      id: "chart_1",
      subtitle: "Million",
      highlight: "Q1",
    });
  });

  it("draws three bars as cards unless the chart was asked for", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new PresentChartTool({ artifacts });
    const points = ["Q1", "Q2", "Q3"].map((x, index) => ({ x, y: index + 4 }));
    const args = { title: "Revenue", chartType: "bar", series: [{ name: "2026", points }] };

    const shaped = (await run(tool, (tool.parseInput(args) as any).value)) as any;
    await run(tool, (tool.parseInput({ ...args, requested: true }) as any).value);

    expect(shaped.value).toMatchObject({ artifactId: "chart_1", type: "metrics" });
    expect(artifacts.snapshot()!.map(({ type }) => type)).toEqual(["metrics", "chart"]);
  });

  it("asks for a written table instead of drawing a plot that would mislead", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new PresentChartTool({ artifacts });
    const series = ["2025", "2026"].map((name) => ({ name, points: [{ x: "Q1", y: 0.00004 }] }));
    const parsed = tool.parseInput({ title: "Revenue", chartType: "line", series });

    const result = (await run(tool, (parsed as any).value)) as any;

    expect(result.error.code).toBe("chart-as-table");
    expect(result.error.message).toContain("| Q1 | 0.00004 | 0.00004 |");
    expect(artifacts.snapshot()).toBeUndefined();
  });

  it("rejects model-supplied markup and unknown properties", () => {
    const tool = new PresentChartTool({ artifacts: new AnswerArtifactRegistry() });
    expect(
      (tool.parseInput({ title: "t", chartType: "bar", svg: "<svg/>", series: [] }) as any).error
        .code,
    ).toBe("unknown-property");
    expect(
      (
        tool.parseInput({
          title: "t",
          chartType: "bar",
          series: [{ name: "a", points: [{ x: "1", y: Number.POSITIVE_INFINITY }] }],
        }) as any
      ).error.code,
    ).toBe("invalid-point");
  });
});

const event = { at: "2026", title: "Launch" };
const metrics = { type: "metrics", title: "Rates", items: [{ label: "EUR", value: 1.1 }] };

async function present(tool: InstanceType<typeof PresentBlockTool>, input: object) {
  const parsed = tool.parseInput(input as Record<string, unknown>);
  return (parsed.ok ? await run(tool, parsed.value) : parsed) as any;
}

describe("present_block", () => {
  it("adds one artifact for each block type", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new PresentBlockTool({ artifacts });
    const derived = { label: "EUR", value: { op: "difference", inputs: [1.1, 1.3] } };
    const blocks = [
      { ...metrics, items: [derived] },
      { type: "timeline", title: "Plan", items: [event, { at: "2027-03", title: "Review" }] },
      {
        type: "table",
        title: "Plans",
        columns: [{ label: "a" }, { label: "b" }],
        rows: [["x", 1]],
      },
    ];

    for (const block of blocks) {
      const result = await present(tool, block);
      const id = `${block.type}_${artifacts.snapshot()!.length}`;
      expect(result.value).toEqual({ artifactId: id, type: block.type, note: PRESENTATION_NOTE });
      expect(artifacts.snapshot()!.at(-1)).toMatchObject({ id, type: block.type });
    }
    expect(artifacts.snapshot()).toHaveLength(blocks.length);
    expect(artifacts.snapshot()![0]).toMatchObject({
      items: [{ label: "EUR", value: 0.2 }],
      calculation: { lines: ["1.3 − 1.1 = 0.2"] },
    });
  });

  it("takes citation tokens out of the texts of a block and keeps the ids it cites", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const citationIds = ["[web:a966f8a4]"];

    await present(new PresentBlockTool({ artifacts }), {
      type: "timeline",
      title: "Plan [url:https://example.com/plan]",
      items: [{ ...event, detail: "Set [source-1:revision-1] early in [Unreleased]" }, event],
      citationIds,
    });

    expect(artifacts.snapshot()![0]).toMatchObject({
      title: "Plan",
      items: [{ detail: "Set early in [Unreleased]" }, event],
      citationIds,
    });
  });

  it("says how many entries were left out of a drawn block", async () => {
    const tool = new PresentBlockTool({ artifacts: new AnswerArtifactRegistry() });
    const zeroDivisor = { label: "a", value: { op: "ratio", inputs: [1, 0] } };

    const result = await present(tool, { ...metrics, items: [...metrics.items, zeroDivisor] });

    expect(result.value.note).toMatch(/^1 of 2 entries were not drawn/u);
    expect(result.value.note).toContain(PRESENTATION_NOTE);

    const table = await present(tool, {
      type: "table",
      title: "Shares",
      columns: [{ label: "Object" }, { label: "Share", numeric: true }],
      rows: [
        ["a", 1],
        ["b", zeroDivisor.value],
      ],
    });
    expect(table.value.note).toMatch(/^1 of 2 entries were not drawn/u);
  });

  it("names why a block was not added", async () => {
    const artifacts = new AnswerArtifactRegistry();
    const tool = new PresentBlockTool({ artifacts });
    const zeroDivisor = { label: "a", value: { op: "ratio", inputs: [1, 0] } };

    expect((await present(tool, { ...metrics, type: "chart" })).error.code).toBe(
      "invalid-block-type",
    );
    expect((await present(tool, { ...metrics, items: [zeroDivisor] })).error).toMatchObject({
      code: "block-empty",
      message:
        "Nothing is left to draw: a figure cannot be computed or the block has too few entries.",
    });
    expect(artifacts.snapshot()).toBeUndefined();

    for (let added = 0; added < 6; added += 1) await present(tool, metrics);
    expect((await present(tool, metrics)).error).toMatchObject({
      code: "block-rejected",
      message: "The block could not be added to this answer.",
    });
    expect(artifacts.snapshot()).toHaveLength(6);
  });
});

describe("artifact registry", () => {
  it("drops candidates that cannot be rendered safely", () => {
    const artifacts = new AnswerArtifactRegistry();
    const registered = artifacts.register([
      candidate("ok"),
      candidate("bad", { fullUrl: "http://insecure.example.com/a.png" }),
    ]);
    expect(registered).toHaveLength(1);
  });

  it("reuses the handle for a repeated candidate", () => {
    const artifacts = new AnswerArtifactRegistry();
    expect(artifacts.register([candidate("a")])[0]!.handle).toBe("img_1");
    expect(artifacts.register([candidate("a")])[0]!.handle).toBe("img_1");
  });

  it("returns no snapshot when nothing was presented", () => {
    expect(new AnswerArtifactRegistry().snapshot()).toBeUndefined();
  });
});
