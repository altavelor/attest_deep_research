import type {
  SearchProviderResult,
  WebPageFetchOptions,
  WebPageFetchResult,
} from "@application/ports";
import { webEvidenceId } from "@application/sources";
import { createSearchResultReader, indexingSearchProvider } from "@application/web";
import { MAX_PROVIDER_PAGE_CHARS, MIN_PROVIDER_PAGE_CHARS, STORED_PAGE_TTL_MS } from "@core/web";
import { ConcurrencyLimiter } from "@shared";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { webSource } from "../support/factories";
import { deferred } from "../support/subAgentSessions";

const URL = "https://example.com/article";
const NEXT = "https://example.com/next";
const ARTICLE = "An article. ".repeat(50);

function hit(url = URL, extractedText?: string): SearchProviderResult {
  return { source: webSource(url), rank: 1, query: "q", extractedText };
}

function response(url: string, content = ARTICLE): WebPageFetchResult {
  return {
    ok: true,
    url,
    finalUrl: url,
    content,
    contentType: "text/plain",
    bytes: content.length,
    truncated: false,
    redirects: [],
  };
}

function setup() {
  let now = Date.now();
  const pages = fakeChatWebPages(100_000);
  const fetch = vi.fn(async (url: string, _options: WebPageFetchOptions) => response(url));
  const stop = new AbortController();
  const limiter = new ConcurrencyLimiter(1);
  const reader = () =>
    createSearchResultReader({ pages, fetch, limiter, now: () => now, stop: stop.signal });
  const find = (url = URL) => pages.get(webEvidenceId(url));
  const finish = () => pages.settle({ timeoutMs: 1 });
  return {
    read: reader(),
    reader,
    pages,
    fetch,
    stop,
    find,
    finish,
    setNow: (time: number) => {
      now = time;
    },
  };
}

describe("background search result reading", () => {
  it("records a page with too little text as failed instead of storing it", async () => {
    const { read, pages, fetch, finish, find } = setup();
    const failed = vi.spyOn(pages, "recordFailure");
    fetch
      .mockImplementationOnce(async (url) => response(url, "x".repeat(499)))
      .mockImplementationOnce(async (url) => response(url, "x".repeat(500)));

    read([hit(URL), hit(NEXT)]);
    await finish();

    expect(failed.mock.calls).toEqual([
      [
        expect.objectContaining({
          url: URL,
          error: "The page has too little text to be indexed.",
        }),
        expect.anything(),
      ],
    ]);
    expect(await find(NEXT)).toMatchObject({ chars: 500 });
  });

  it("returns search and scoped batch results unchanged while a download is in flight", async () => {
    const { read, pages, fetch, finish, find } = setup();
    const started = deferred<void>();
    const network = deferred<WebPageFetchResult>();
    const embedding = deferred<void>();
    const embeddingStarted = deferred<void>();
    const nextStarted = deferred<void>();
    const save = vi.spyOn(pages, "save");
    vi.spyOn(pages, "embed").mockImplementationOnce(() => {
      embeddingStarted.resolve();
      return embedding.promise;
    });
    fetch
      .mockImplementationOnce(() => {
        started.resolve();
        return network.promise;
      })
      .mockImplementationOnce(async () => {
        nextStarted.resolve();
        return response(NEXT);
      });
    const hits = [hit()];
    const batch = [{ query: "q", results: [hit(NEXT)], failed: false }];
    const scoped = { search: vi.fn(), searchBatch: async () => batch };
    const provider = indexingSearchProvider(
      { search: async () => hits, scoped: () => scoped },
      read,
    );
    const search = new AbortController();

    expect(await provider.search("q", { signal: search.signal })).toBe(hits);
    await started.promise;
    expect(await provider.scoped!().searchBatch!([])).toBe(batch);
    search.abort();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(await find()).toBeUndefined();
    const pending = pages.pending(webEvidenceId(URL));
    expect(pending).toBeDefined();

    network.resolve(response(URL));
    await embeddingStarted.promise;
    expect(pages.pending(webEvidenceId(URL))).toBeUndefined();
    await nextStarted.promise;
    expect(fetch).toHaveBeenCalledTimes(2);
    embedding.resolve();
    await finish();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL, NEXT]);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      timeoutMs: 15_000,
      maxResponseBytes: 2_097_152,
      maxContentChars: pages.maxPageChars,
    });
    expect(save.mock.calls[0]?.[1]).toBe(fetch.mock.calls[0]?.[1]?.signal);
    const saved = await find();
    expect(saved).toMatchObject({ status: "found", text: ARTICLE });
    expect(await pending).toEqual({
      version: saved?.version,
      fetchedAt: saved?.fetchedAt,
      finalUrl: URL,
    });
  });

  it("preserves search output when a result is malformed or the callback throws", async () => {
    const { read, fetch, finish } = setup();
    const hits = [null, { rank: 1, query: "q" }, hit()] as SearchProviderResult[];
    const onResults = vi.fn(read).mockImplementationOnce(() => {
      throw new Error("Background callback failed.");
    });
    const outcomes = [
      { query: "failed-callback", results: [hit(NEXT)], failed: false },
      { query: "valid", results: hits, failed: false },
    ];
    const provider = indexingSearchProvider(
      {
        search: async () => hits,
        searchBatch: async () => outcomes,
      },
      onResults,
    );

    expect(await provider.searchBatch!([])).toBe(outcomes);
    expect(await provider.search("q")).toBe(hits);
    await finish();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL]);
  });

  it("deduplicates canonical URLs for the run and skips a copy until the TTL expires", async () => {
    const { read, reader, fetch, find, finish, setNow } = setup();
    read([hit(), hit(URL + "#same")]);
    await finish();
    const fetchedAt = Date.parse((await find())!.fetchedAt);
    setNow(fetchedAt + STORED_PAGE_TTL_MS - 1);
    reader()([hit()]);
    await finish();
    expect(fetch).toHaveBeenCalledTimes(1);

    setNow(fetchedAt + STORED_PAGE_TTL_MS);
    read([hit()]);
    reader()([hit()]);
    await finish();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps enough provider text after failure or a bot check and caps a long copy", async () => {
    const { read, fetch, pages, find, finish } = setup();
    const embed = vi.spyOn(pages, "embed");
    const failed = vi.spyOn(pages, "recordFailure");
    const short = "https://example.com/short";
    const text = "p".repeat(MAX_PROVIDER_PAGE_CHARS + 1);
    const enough = "x".repeat(MIN_PROVIDER_PAGE_CHARS);
    fetch
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(response(NEXT, "Please verify you are human"))
      .mockRejectedValueOnce(new Error("Offline"));
    read([hit(URL, text), hit(NEXT, enough), hit(short, enough.slice(1))]);
    await finish();

    expect(await find()).toMatchObject({
      origin: "search-provider",
      truncated: true,
      text: text.slice(0, MAX_PROVIDER_PAGE_CHARS),
    });
    expect(await find(NEXT)).toMatchObject({ origin: "search-provider", text: enough });
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ url: short, error: "Page fetch failed." }),
      expect.any(AbortSignal),
    );
    expect(embed.mock.calls.map(([id]) => id)).toEqual([webEvidenceId(URL), webEvidenceId(NEXT)]);
  });

  it("records an explicitly unsafe fetch and refuses its provider text", async () => {
    const { read, fetch, pages, find, finish } = setup();
    const failed = vi.spyOn(pages, "recordFailure");
    fetch.mockResolvedValue({
      ok: false,
      error: {
        code: "web-fetch-redirect",
        message: "Redirect target is not allowed.",
        retryable: false,
        details: { reason: "non-public-address" },
      },
    });
    read([hit(URL, "p".repeat(MIN_PROVIDER_PAGE_CHARS))]);
    await finish();

    expect(await find()).toBeUndefined();
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ url: URL, error: "Redirect target is not allowed." }),
      expect.any(AbortSignal),
    );
  });

  it("checks both ends of a download against the public URL policy and search host scope", async () => {
    const { read, fetch, pages, finish } = setup();
    const foreign = "https://example.net/";
    const unsafe = "http://127.0.0.1/";
    const failed = vi.spyOn(pages, "recordFailure");
    const save = vi.spyOn(pages, "save");
    const content = "p".repeat(MIN_PROVIDER_PAGE_CHARS);
    fetch.mockImplementation(
      async (url) =>
        ({ ...response(url), finalUrl: url === URL ? foreign : unsafe }) as WebPageFetchResult,
    );
    read([hit(foreign), hit(unsafe), hit(URL, content), hit(NEXT, content)], ["example.com"]);
    await finish();

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL, NEXT]);
    expect(save).not.toHaveBeenCalled();
    expect(failed.mock.calls.map(([page]) => page.error)).toEqual([
      "Page is outside the sub-agent resource allow-list.",
      "The fetched page URL is not allowed.",
    ]);
  });

  it("aborts running downloads and drops queued jobs when the run stops", async () => {
    const { read, fetch, pages, find, finish, stop } = setup();
    const started = deferred<AbortSignal>();
    const abortReceived = deferred<void>();
    fetch.mockImplementationOnce((_, options) => {
      const { signal } = options;
      started.resolve(signal!);
      return new Promise((resolve) =>
        signal!.addEventListener(
          "abort",
          () => {
            abortReceived.resolve();
            resolve(response(URL));
          },
          { once: true },
        ),
      );
    });
    read([hit(), hit(NEXT)]);

    const signal = await started.promise;
    stop.abort();
    await abortReceived.promise;
    await finish();
    expect(signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(pages.pending(webEvidenceId(URL))).toBeUndefined();
    expect(await find()).toBeUndefined();
  });

  it("discards a result that lost its download ownership during removal", async () => {
    const { read, fetch, pages, find, finish } = setup();
    const started = deferred<void>();
    const network = deferred<WebPageFetchResult>();
    const failed = vi.spyOn(pages, "recordFailure");
    fetch.mockImplementationOnce(() => {
      started.resolve();
      return network.promise;
    });
    read([hit()]);
    await started.promise;
    await pages.remove(webEvidenceId(URL));
    network.resolve(response(URL));
    await finish();

    expect(await find()).toBeUndefined();
    expect(failed).not.toHaveBeenCalled();
  });
});
