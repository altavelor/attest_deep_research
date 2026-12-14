import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, PluginDebugLogger } from "@adapters/settings";
import {
  registerConversationEvidence,
  recordConversationCitationUsages,
} from "@core/chat/sourceRegistry";
import { webSource } from "../support/factories";
import { webEvidenceId } from "@application/sources";
import { createChatPageReader } from "@apps/obsidian/composition/webSearchFactory";
import { eventually, settle } from "../support/async";
import { page, setupChatWebPages } from "../support/chatWebPages";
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

it("expires a queued foreground request and holds the admitted native slot until it settles", async () => {
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const native = deferred<ReturnType<typeof nativeResponse>>();
    requestUrl.mockReturnValueOnce(native.promise).mockResolvedValue(nativeResponse("Fresh data."));
    const fetch = createObsidianRequestFetch(new ConcurrencyLimiter(1), 20);
    const active = fetch("https://first.example.org/", undefined, 10).catch((error) => error);
    let queuedError: unknown;
    const queued = fetch("https://queued.example.org/").catch((error) => {
      queuedError = error;
    });

    await vi.advanceTimersByTimeAsync(19);
    expect(await active).toMatchObject({ name: "AbortError" });
    expect(queuedError).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(queuedError).toMatchObject({ name: "AbortError" });
    expect(requestUrl).toHaveBeenCalledOnce();

    native.resolve(nativeResponse("Late data."));
    await queued;
    await expect(fetch("https://next.example.org/").then((result) => result.text())).resolves.toBe(
      "Fresh data.",
    );
    expect(requestUrl.mock.calls.map(([request]) => request.url)).toEqual([
      "https://first.example.org/",
      "https://next.example.org/",
    ]);
  } finally {
    vi.useRealTimers();
    requestUrl.mockReset();
  }
});

it("fences every queued reread from a second Sources window before removal or clear", async () => {
  const { pages, settings: indexSettings } = setupChatWebPages();
  indexSettings.embedding = null;
  const settings = { ...DEFAULT_SETTINGS, webSources: [] };
  const logger = new PluginDebugLogger({ getSettings: () => settings });
  const first = createChatPageReader(settings, logger, pages, { sources: [] });
  const second = createChatPageReader(settings, logger, pages, { sources: [] });
  const native = deferred<ReturnType<typeof nativeResponse>>();
  requestUrl
    .mockReset()
    .mockReturnValueOnce(native.promise)
    .mockReturnValueOnce(native.promise)
    .mockReturnValueOnce(native.promise)
    .mockResolvedValue(nativeResponse("A valid page for the transport check."));
  const signal = new AbortController().signal;
  const urls = ["one", "two", "three"].map((key) => `https://${key}.example.org/`);
  const removedUrl = "https://removed.example.org/";
  const removedId = webEvidenceId(removedUrl);
  await pages.save(page(removedId, { url: removedUrl, finalUrl: removedUrl }));
  const occupying = first.readAgain(urls, signal);
  await eventually(() => expect(requestUrl).toHaveBeenCalledTimes(3));

  const clearUrls = ["four", "five", "six", "seven"].map((key) => `https://${key}.example.org/`);
  let removalSettled = false;
  const removed = second.readAgain([removedUrl], signal).finally(() => {
    removalSettled = true;
  });
  const cleared = second.readAgain(clearUrls, signal);
  await pages.remove(removedId);
  await settle(2);
  const stoppedBeforeClear = removalSettled;
  await pages.clear();
  native.resolve(nativeResponse("Late native data."));
  await Promise.all([occupying, removed, cleared]);

  expect(stoppedBeforeClear).toBe(true);
  expect(requestUrl.mock.calls.map(([request]) => request.url).sort()).toEqual(urls.sort());
  expect(await pages.list()).toEqual([]);
  requestUrl.mockReset();
});

it("protects an artifact-only source when the composed Sources reader rereads it", async () => {
  const { pages, settings: indexSettings, capacity } = setupChatWebPages();
  indexSettings.embedding = null;
  capacity.maxBytes = 1;
  const settings = { ...DEFAULT_SETTINGS, webSources: [] };
  const logger = new PluginDebugLogger({ getSettings: () => settings });
  const url = "https://artifact.example.org/";
  const evidenceId = webEvidenceId(url);
  const chunk = {
    id: evidenceId,
    source: webSource(url),
    text: "Original",
    contentHash: "old",
    score: 1,
  };
  const { registry, revisionIdByEvidenceId } = registerConversationEvidence(
    { sources: [] },
    [chunk],
    new Date().toISOString(),
  );
  const cited = recordConversationCitationUsages(registry, "message", "", new Map(), [
    revisionIdByEvidenceId.get(evidenceId)!,
  ]);
  const reader = createChatPageReader(settings, logger, pages, cited);
  requestUrl.mockResolvedValue(nativeResponse("New content for the cited artifact."));
  try {
    await reader.readAgain([url], new AbortController().signal);
    expect(await pages.get(evidenceId)).toMatchObject({ cited: true });
  } finally {
    requestUrl.mockReset();
  }
});
