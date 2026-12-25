import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { executeTool } from "@core/agent";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import { SearchProvider } from "@application/ports";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";

function pageResponse(content: string) {
  return {
    ok: true,
    url: "https://example.com/article",
    finalUrl: "https://example.com/article",
    content,
    contentType: "text/html",
    bytes: content.length,
    truncated: false,
    redirects: [],
  };
}

describe("WebFetchUrlTool", () => {
  it("registers a fresh URL, fetches it, and returns page content as evidence", async () => {
    const fetchPage = vi.fn().mockResolvedValue(pageResponse("Direct page body."));
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => "url-handle" });
    const tool = new WebFetchUrlTool({ provider, evidence });

    const execution = await executeTool(tool, {
      id: "call",
      name: "fetch_url",
      arguments: { url: "https://example.com/article" },
    });

    expect(fetchPage).toHaveBeenCalledWith("https://example.com/article", expect.any(Object));
    expect(execution).toMatchObject({
      ok: true,
      value: { content: "Direct page body.", untrustedEvidence: true },
    });
    expect(evidence.snapshot().evidence[0]?.text).toBe("Direct page body.");
  });

  it("fetches a URL after search results filled the registry, until the page slots are taken", async () => {
    const fetchPage = vi.fn().mockResolvedValue(pageResponse("Direct page body."));
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const tool = new WebFetchUrlTool({ provider: { search: vi.fn(), fetchPage }, evidence });
    for (let index = 0; index < 200; index += 1) {
      evidence.registerWebResult(
        { url: `https://example.com/${index}`, title: "", snippet: "", rank: 1 },
        { callId: "search", query: "q" },
      );
    }
    const fetchUrl = (url: string) =>
      executeTool(tool, { id: "call", name: "fetch_url", arguments: { url } });

    expect(await fetchUrl("https://example.com/article")).toMatchObject({ ok: true });
    expect(await fetchUrl("https://example.com/other")).toMatchObject({
      ok: false,
      error: { code: "web-result-capacity" },
    });
  });

  it("checks cancellation before registering a URL and during the provider request", async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async (_url, options) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort();
      return { ...pageResponse("Late content"), ok: true as const };
    });
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const tool = new WebFetchUrlTool({ provider: { search: vi.fn(), fetchPage }, evidence });
    const run = (url: string) =>
      executeTool(
        tool,
        { id: "url", name: "fetch_url", arguments: { url } },
        { signal: controller.signal },
      );
    const listed = evidence.registerWebResult(
      { url: "https://example.com/article", title: "Article", snippet: "Snippet", rank: 1 },
      { callId: "search", query: "q" },
    );
    const failure = {
      ok: false,
      error: {
        code: "web-fetch-cancelled",
        message: "Page fetch was cancelled.",
        retryable: false,
      },
    };

    expect(await run(listed.canonicalUrl)).toMatchObject(failure);
    expect(await run("https://example.com/second")).toMatchObject(failure);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(evidence.remainingWebCapacity()).toBe(1);
    expect(evidence.snapshot().evidence).toHaveLength(1);
    expect(evidence.snapshot().evidence[0]?.text).toBe("Snippet");
  });

  it("returns the handles of at most eight images, those with a position first, and lists the described ones", async () => {
    const image = (name: string, extra = {}) => ({
      id: `page:https://example.com/${name}.jpg`,
      origin: "page" as const,
      fullUrl: `https://example.com/${name}.jpg`,
      alt: "A photo",
      sourceUrl: "https://example.com/article",
      sourceLabel: "example.com",
      ...extra,
    });
    const response = {
      ...pageResponse("Body with a picture."),
      pageImages: [
        ...Array.from({ length: 9 }, (_, index) => image(`plain-${index}`)),
        ...Array.from({ length: 8 }, (_, index) =>
          image(`marked-${index}`, { position: { kind: "offset", at: index } }),
        ),
        image("placed", {
          position: { kind: "offset", at: 3 },
          description: "A bridge at dusk",
          descriptionSource: "caption",
        }),
      ],
    };
    const provider: SearchProvider = {
      search: vi.fn(),
      fetchPage: vi.fn().mockResolvedValue(response),
    };
    const artifacts = new AnswerArtifactRegistry();
    const tool = new WebFetchUrlTool({
      provider,
      evidence: new ResearchEvidenceRegistry({ createHandle: () => "url-handle" }),
      artifacts,
    });

    const execution = (await executeTool(tool, {
      id: "call",
      name: "fetch_url",
      arguments: { url: "https://example.com/article" },
    })) as any;

    expect(execution.value.imageIds).toHaveLength(8);
    expect(execution.value.imageIds[0]).toBe(execution.value.images[0].imageId);
    expect(artifacts.resolve("img_9")).toBeUndefined();
    expect(execution.value.images).toEqual([
      {
        imageId: "img_1",
        description: "A bridge at dusk",
        descriptionSource: "caption",
        sourceUrl: "https://example.com/article",
      },
    ]);
    expect(artifacts.resolve("img_1")?.fullUrl).toBe("https://example.com/placed.jpg");
    expect(artifacts.resolve("img_1")?.origin).toBe("page");
  });

  it("rejects non-public URLs before any network access", async () => {
    const fetchPage = vi.fn();
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const tool = new WebFetchUrlTool({
      provider,
      evidence: new ResearchEvidenceRegistry({ createHandle: () => "h" }),
    });

    await expect(
      executeTool(tool, {
        id: "call",
        name: "fetch_url",
        arguments: { url: "http://localhost/secret" },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "unsafe-web-url" } });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("refuses a reader-proxy wrapper and tells the model to fetch the target directly", async () => {
    const fetchPage = vi.fn();
    const tool = new WebFetchUrlTool({
      provider: { search: vi.fn(), fetchPage },
      evidence: new ResearchEvidenceRegistry({ createHandle: () => "h" }),
    });

    const execution = await executeTool(tool, {
      id: "call",
      name: "fetch_url",
      arguments: { url: "https://r.jina.ai/https://api.example.com/data.json" },
    });

    expect(execution).toMatchObject({
      ok: false,
      error: {
        code: "unsafe-web-url",
        message: expect.stringContaining("give the target address itself"),
      },
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });
});
