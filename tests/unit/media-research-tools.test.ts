import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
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

    expect(result.ok).toBe(true);
    expect((source.searchImages as any).mock.calls[0]![1]).toMatchObject({
      signal: controller.signal,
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

  it("reports that no image resource is enabled instead of a bare no-match", async () => {
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [] },
      artifacts: new AnswerArtifactRegistry(),
    });
    const result = (await run(tool, { query: "cats", limit: 6 })) as any;
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("no-image-sources");
    expect(result.error.message).not.toMatch(/fetch a page/);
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

  it("does not list images that pages registered in this run", async () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register([candidate("page-1", { origin: "page" })]);
    const tool = new ImageSearchTool({
      registry: { enabledImageSources: () => [fakeSource([])] },
      artifacts,
    });
    const result = (await run(tool, { query: "solar system", limit: 6 })) as any;
    expect(result.error.code).toBe("no-image-candidates");
  });
});

describe("figure registry", () => {
  it("builds the picture of a figure from a handle with the writer's caption and crop", () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register([candidate("a")]);
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.5 };

    expect(artifacts.figure({ imageId: "img_1", caption: "Seen", crop })).toMatchObject({
      alt: candidate("a").alt,
      caption: "Seen",
      crop,
    });
    expect(artifacts.figure({ imageId: "img_1" })).not.toHaveProperty("crop");
    expect(artifacts.figure({ imageId: "img_9" })).toBeUndefined();
  });
});

describe("page handles", () => {
  it("registers a page of a vault PDF by its relative path, refuses an unsafe one and gives a changed file a new handle", () => {
    const artifacts = new AnswerArtifactRegistry();
    const first = artifacts.registerPage(
      { documentPath: "Docs/scan.pdf", contentHash: "stat:9:1" },
      3,
      "scan.pdf",
    );

    expect(artifacts.resolve(first)).toMatchObject({
      id: "vault:Docs/scan.pdf#render:3",
      origin: "document",
      vaultSource: { documentPath: "Docs/scan.pdf", locator: "render:3", contentHash: "stat:9:1" },
      alt: "Page 3 of scan.pdf",
      description: "Page 3",
      sourceUrl: "Docs/scan.pdf",
      sourceLabel: "scan.pdf",
    });
    expect(
      artifacts.registerPage(
        { documentPath: "Docs/scan.pdf", contentHash: "stat:9:1" },
        3,
        "scan.pdf",
      ),
    ).toBe(first);
    const again = artifacts.registerPage(
      { documentPath: "Docs/scan.pdf", contentHash: "stat:9:2" },
      3,
      "scan.pdf",
    );
    expect(again).not.toBe(first);
    expect(artifacts.handleFor("vault:Docs/scan.pdf#render:3")).toBe(again);
    expect(artifacts.resolve(first)?.vaultSource?.contentHash).toBe("stat:9:1");
    expect(artifacts.resolve(again)?.vaultSource?.contentHash).toBe("stat:9:2");
    for (let index = 0; index < 58; index += 1) {
      artifacts.register([candidate(`fill${index}`)]);
    }
    artifacts.register([candidate("overflow")]);
    expect(artifacts.resolve(first)).toBeUndefined();
    expect(artifacts.handleFor("vault:Docs/scan.pdf#render:3")).toBe(again);
    expect(
      artifacts.figure({ imageId: again, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    ).toMatchObject({ sourceUrl: "Docs/scan.pdf", crop: { width: 0.5 } });
    for (const [path, page] of [
      ["../scan.pdf", 1],
      ["/Users/me/scan.pdf", 1],
      [".attest/scan.pdf", 1],
      ["Docs/scan.pdf", 0],
    ] as const) {
      expect(artifacts.registerPage({ documentPath: path }, page, "scan.pdf")).toBe("");
    }
    expect(artifacts.registerPage({ documentPath: "Docs/b.pdf" }, 1, "b.pdf")).toMatch(/^img_\d+$/);
  });
});

describe("web page handles", () => {
  const source = { url: "https://docs.example.com/report.pdf", fileBytes: 900, title: "Report" };

  it("registers a page of a web PDF, gives a changed file a new handle and places it only once settled", () => {
    const artifacts = new AnswerArtifactRegistry();
    const handle = artifacts.registerWebPage(source, 4);

    expect(artifacts.resolve(handle)).toMatchObject({
      id: "web:https://docs.example.com/report.pdf#render:4",
      origin: "page",
      pageRender: { url: source.url, fileBytes: 900, page: 4 },
      alt: "Page 4 of Report",
      sourceUrl: source.url,
    });
    expect(artifacts.registerWebPage(source, 4)).toBe(handle);
    expect(artifacts.registerWebPage({ ...source, fileBytes: 901 }, 4)).not.toBe(handle);
    expect(artifacts.pageRenderCandidate(handle)).toEqual({
      source: { kind: "web", url: source.url, fileBytes: 900 },
      page: 4,
    });
    expect(artifacts.pageRenderCandidate("img_99")).toBeUndefined();

    expect(artifacts.figure({ imageId: handle })).toBeUndefined();
    artifacts.settle(handle, "bad id/..");
    expect(artifacts.figure({ imageId: handle })).toBeUndefined();
    artifacts.settle(handle, "page_one-1");
    const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };
    expect(artifacts.figure({ imageId: handle, crop })).toEqual({
      id: "web:https://docs.example.com/report.pdf#render:4",
      chatImage: "page_one-1",
      alt: "Page 4 of Report",
      sourceUrl: source.url,
      sourceLabel: "Report",
      crop,
    });
  });

  it("refuses a page that is not a public address or page number and an untitled one takes its address as label", () => {
    const artifacts = new AnswerArtifactRegistry();
    for (const [url, page] of [
      ["https://user:pw@docs.example.com/a.pdf", 1],
      ["file:///etc/a.pdf", 1],
      ["http://localhost/a.pdf", 1],
      ["http://docs.example.com/a.pdf", 1],
      ["https://docs.example.com/a.pdf", 0],
    ] as const) {
      expect(artifacts.registerWebPage({ url, fileBytes: 5, title: "A" }, page)).toBe("");
    }
    const handle = artifacts.registerWebPage({ ...source, title: " " }, 1);
    expect(artifacts.resolve(handle)).toMatchObject({ sourceLabel: source.url });
  });
});

describe("image handle capacity", () => {
  const many = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => candidate(`c${from + i}`));

  it("drops the least recently returned handle when full and never one an answer shows", async () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register(many(60));
    artifacts.pin("img_1");
    artifacts.register([candidate("c2")]);

    const added = artifacts.register(many(2, 61));

    expect(added.map((entry) => entry.handle)).toEqual(["img_61", "img_62"]);
    expect(artifacts.resolve("img_1")?.id).toBe("c1");
    expect(artifacts.resolve("img_2")?.id).toBe("c2");
    expect(artifacts.resolve("img_3")).toBeUndefined();
    expect(artifacts.resolve("img_4")).toBeUndefined();
    expect(artifacts.register([candidate("c3")])[0].handle).toBe("img_63");
    expect(artifacts.figure({ imageId: "img_3" })).toBeUndefined();
    expect(
      await run(new PresentImageGalleryTool({ artifacts }), { imageIds: ["img_3"] }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "unknown-image-id",
        message: "img_3 is not an image discovered in this answer.",
      },
    });
  });

  it("pins the handles of a figure and of a gallery", async () => {
    const artifacts = new AnswerArtifactRegistry();
    artifacts.register(many(60));
    artifacts.figure({ imageId: "img_1" });
    await run(new PresentImageGalleryTool({ artifacts }), { imageIds: ["img_2"] });

    artifacts.register(many(60, 61));

    expect(artifacts.resolve("img_1")?.id).toBe("c1");
    expect(artifacts.resolve("img_2")?.id).toBe("c2");
    expect(artifacts.resolve("img_3")).toBeUndefined();

    const attached = artifacts.registerAttachment({
      id: "one",
      chatImage: "one",
      mimeType: "image/png",
      width: 4,
      height: 3,
      bytes: 9,
    });
    artifacts.register(many(60, 200));
    expect(artifacts.resolve(attached)?.id).toBe("attachment:one");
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

  it("refuses a web PDF page, which has no picture until the answer places it", async () => {
    const { artifacts, tool } = toolWith([]);
    const handle = artifacts.registerWebPage(
      { url: "https://docs.example.com/a.pdf", fileBytes: 5, title: "A" },
      1,
    );

    const result = (await run(tool, { imageIds: [handle] })) as any;

    expect(result).toMatchObject({
      ok: false,
      error: { code: "unusable-image", message: `${handle} cannot be displayed safely.` },
    });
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
