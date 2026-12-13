import { afterEach, describe, expect, it, vi } from "vitest";
import { DuckDuckGoSearchProvider } from "@adapters/web";
import { createObsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { ConcurrencyLimiter } from "@shared";
import { deferred } from "../support/subAgentSessions";

const { requestUrl } = vi.hoisted(() => ({ requestUrl: vi.fn() }));

vi.mock("obsidian", async (importOriginal) => ({
  ...(await importOriginal<typeof import("obsidian")>()),
  requestUrl,
}));

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function nativeResponse(content: string) {
  return {
    arrayBuffer: new TextEncoder().encode(content).buffer,
    status: 200,
    headers: { "content-type": "text/plain" },
  };
}

describe("background page transport", () => {
  afterEach(() => {
    vi.useRealTimers();
    requestUrl.mockReset();
  });

  it("starts each network deadline after native admission and drops a cancelled queued read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const firstUrl = "https://example.org/first";
    const nextUrl = "https://example.org/next";
    const nativeFirst = deferred<ReturnType<typeof nativeResponse>>();
    const nativeNext = deferred<ReturnType<typeof nativeResponse>>();
    requestUrl.mockReturnValueOnce(nativeFirst.promise).mockReturnValueOnce(nativeNext.promise);
    const provider = new DuckDuckGoSearchProvider({ pageFetchIntervalMs: 0 });
    const read = provider.createPageReader(createObsidianRequestFetch(new ConcurrencyLimiter(1)));
    const timeoutMs = 15_000;

    const first = read(firstUrl, { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    await expect(first).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-timeout", message: "Page fetch timed out." },
    });
    expect(requestUrl.mock.calls.map(([request]) => request.url)).toEqual([firstUrl]);

    const stop = new AbortController();
    const cancelled = read("https://example.net/cancelled", { timeoutMs, signal: stop.signal });
    let nextFinished = false;
    const next = read(nextUrl, { timeoutMs }).finally(() => {
      nextFinished = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await expect(cancelled).resolves.toMatchObject({ ok: false });

    await vi.advanceTimersByTimeAsync(31_000);
    expect(nextFinished).toBe(false);
    expect(requestUrl.mock.calls.map(([request]) => request.url)).toEqual([firstUrl]);
    nativeFirst.resolve(nativeResponse("Late data."));
    await vi.advanceTimersByTimeAsync(0);
    expect(requestUrl.mock.calls.map(([request]) => request.url)).toEqual([firstUrl, nextUrl]);

    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(nextFinished).toBe(false);
    nativeNext.resolve(nativeResponse("Fresh data."));
    await expect(next).resolves.toMatchObject({ ok: true, content: "Fresh data." });
  });
});
