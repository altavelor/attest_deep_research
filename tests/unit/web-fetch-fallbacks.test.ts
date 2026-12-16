import { WebSourceProfile } from "@core/web";
import {
  createFetchFallbackProviders,
  JinaReaderFetchProvider,
  WaybackFetchProvider,
  ZyteFetchProvider,
} from "@adapters/web";

import { settle } from "../support/async";
import { deferred } from "../support/subAgentSessions";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("JinaReaderFetchProvider", () => {
  it("fetches r.jina.ai with the key and returns markdown content", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: {
          content: "# Page\n![diagram](/diagram.png)\ntext\n[A](/a)\n[B](/b)\n[C](/c)",
          url: "https://a.dev/final",
        },
      }),
    );
    const provider = new JinaReaderFetchProvider("key-1", { fetch: fetchMock });

    const caller = new AbortController();
    const page = await provider.fetchPage("https://a.dev/", { signal: caller.signal });
    caller.abort();
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://r.jina.ai/https://a.dev/");
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer key-1",
    );
    expect(page).toMatchObject({
      ok: true,
      finalUrl: "https://a.dev/final",
      content: "# Page\n\ntext",
      contentType: "text/markdown",
    });
  });

  it("propagates caller cancellation to HTTP and cancels the response body", async () => {
    const cancelBody = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelBody });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const provider = new JinaReaderFetchProvider("key", { fetch: fetchMock });
    const caller = new AbortController();

    const pending = provider.fetchPage("https://a.dev/", { signal: caller.signal });
    await settle(1);
    caller.abort();

    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-cancelled" },
    });
    expect(cancelBody).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it("fails on empty content", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { content: "" } }));
    const provider = new JinaReaderFetchProvider("key", { fetch: fetchMock as typeof fetch });
    await expect(provider.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-empty-content" },
    });
  });
});

describe("ZyteFetchProvider", () => {
  it("posts to the extract endpoint with basic auth and extracts readable text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        url: "https://a.dev/",
        browserHtml:
          '<html><body><article><p>Useful text.</p><a href="/next">Next</a></article></body></html>',
      }),
    );
    const provider = new ZyteFetchProvider("zyte-key", { fetch: fetchMock as typeof fetch });

    const page = await provider.fetchPage("https://a.dev/");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.zyte.com/v1/extract");
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(init?.headers?.authorization).toBe(
      `Basic ${Buffer.from("zyte-key:", "utf8").toString("base64")}`,
    );
    expect(JSON.parse(init?.body as string)).toEqual({ url: "https://a.dev/", browserHtml: true });
    expect(page).toMatchObject({
      ok: true,
      content: expect.stringContaining("Useful text."),
      pageLinks: [{ text: "Next", url: "https://a.dev/next" }],
    });
  });

  it("rejects a response exceeding the requested byte limit from either headers or stream", async () => {
    const body = JSON.stringify({ browserHtml: "<p>текст</p>" });
    const cap = new TextEncoder().encode(body).byteLength - 1;
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new ZyteFetchProvider("key", { fetch: fetchMock });
    for (const headers of [{ "content-length": String(cap + 1) }, undefined]) {
      fetchMock.mockResolvedValueOnce(new Response(body, { headers }));
      await expect(
        provider.fetchPage("https://a.dev/", { maxResponseBytes: cap }),
      ).resolves.toEqual({
        ok: false,
        error: {
          code: "web-fetch-response-too-large",
          message: "Page response exceeded the size limit.",
          retryable: false,
          details: { maxBytes: cap },
        },
      });
    }
    fetchMock.mockResolvedValueOnce(new Response(body));
    await expect(
      provider.fetchPage("https://a.dev/", { maxResponseBytes: cap + 1 }),
    ).resolves.toMatchObject({
      ok: true,
      content: "текст",
    });
  });
});

describe("WaybackFetchProvider", () => {
  it("resolves the closest snapshot and fetches it through the page fetcher", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        archived_snapshots: {
          closest: { available: true, url: "http://web.archive.org/web/2026/https://a.dev/" },
        },
      }),
    );
    const innerFetchPage = vi.fn().mockResolvedValue({ ok: true, content: "archived" });
    const provider = new WaybackFetchProvider(
      { fetchPage: innerFetchPage },
      { fetch: fetchMock as typeof fetch },
    );

    const page = await provider.fetchPage("https://a.dev/");
    expect(innerFetchPage).toHaveBeenCalledWith(
      "https://web.archive.org/web/2026/https://a.dev/",
      expect.anything(),
    );
    expect(page).toMatchObject({ ok: true, content: "archived" });
  });

  it("uses one deadline for the lookup and the snapshot fetch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const timedOut = {
        ok: false,
        error: { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
      };
      const fetch = vi.fn<typeof globalThis.fetch>();
      const provider = new WaybackFetchProvider({}, { fetch });
      const belowTimerResolution = provider.fetchPage("https://a.dev/", { timeoutMs: 0.5 });
      expect(fetch).not.toHaveBeenCalled();
      await expect(belowTimerResolution).resolves.toEqual(timedOut);

      for (const timeoutMs of [100, 100.5]) {
        const response = jsonResponse({
          archived_snapshots: {
            closest: { available: true, url: "https://web.archive.org/web/2026/https://a.dev/" },
          },
        });
        const lookup = deferred<Response>();
        const fetchMock = vi.fn<typeof fetch>().mockReturnValue(lookup.promise);
        const innerFetchPage = vi.fn().mockImplementation(() => new Promise(() => undefined));
        const provider = new WaybackFetchProvider(
          { fetchPage: innerFetchPage },
          { fetch: fetchMock },
        );

        const pending = provider.fetchPage("https://a.dev/", {
          timeoutMs,
          maxResponseBytes: 1024,
        });
        await vi.advanceTimersByTimeAsync(40);
        lookup.resolve(response);
        await settle(1);
        expect(innerFetchPage).toHaveBeenCalledWith(
          "https://web.archive.org/web/2026/https://a.dev/",
          expect.objectContaining({ timeoutMs: 60, maxResponseBytes: 1024 }),
        );
        const snapshotSignal: AbortSignal = innerFetchPage.mock.calls[0]?.[1]?.signal;
        expect(snapshotSignal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(59);
        expect(snapshotSignal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(timeoutMs - 99);
        expect(snapshotSignal.aborted).toBe(true);
        await expect(pending).resolves.toEqual(timedOut);
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails cleanly when no snapshot exists", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ archived_snapshots: {} }));
    const provider = new WaybackFetchProvider(
      { fetchPage: vi.fn() },
      { fetch: fetchMock as typeof fetch },
    );
    await expect(provider.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-no-snapshot" },
    });
  });
});

describe("createFetchFallbackProviders", () => {
  const pageFetcher = { fetchPage: vi.fn() };

  it("includes Jina and Zyte only when enabled with a key; Wayback always closes the chain", () => {
    const profiles: WebSourceProfile[] = [
      { sourceId: "jina", activation: "auto", credentials: { apiKey: "j" } },
      { sourceId: "zyte", activation: "off", credentials: { apiKey: "z" } },
    ];
    const providers = createFetchFallbackProviders(profiles, pageFetcher);
    expect(providers.map((provider) => provider.id)).toEqual(["jina", "wayback"]);
  });

  it("is wayback-only when nothing else is configured", () => {
    const providers = createFetchFallbackProviders([], pageFetcher);
    expect(providers.map((provider) => provider.id)).toEqual(["wayback"]);
  });
});
