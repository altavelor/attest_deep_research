import {
  WebPageFetcher,
  isDataPageContentType,
  isDocumentContentType,
} from "@adapters/web/WebPageFetcher";
import { HostRequestThrottle } from "@adapters/web/HostRequestThrottle";
import { DuckDuckGoSearchProvider } from "@adapters/web";
import type { PdfPageTextParser } from "@adapters/extractors";
import { responseBytesForBatch } from "@adapters/research-tools/web/fetchRegisteredWebPage";
import { ConcurrencyLimiter } from "@shared";
import { settle } from "../support/async";

function streamOf(chunks: Uint8Array[], pulls: { count: number }): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      pulls.count += 1;
      controller.enqueue(chunks[index]);
      index += 1;
    },
  });
}

function fetcherFor(
  chunks: Uint8Array[],
  contentType: string,
  pulls = { count: 0 },
  headers: Record<string, string> = {},
) {
  const requestPage = vi.fn(
    async () =>
      new Response(streamOf(chunks, pulls), {
        status: 200,
        headers: { "content-type": contentType, ...headers },
      }),
  );
  const fetcher = new WebPageFetcher({
    requestPage,
    throttle: new HostRequestThrottle({ perHostIntervalMs: 0 }),
    defaultTimeoutMs: 1_000,
  });
  return { fetcher, pulls, requestPage };
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("WebPageFetcher size handling for text pages", () => {
  it("truncates an oversized html page instead of failing it", async () => {
    const lead = "<html><body><h1>Nvidia</h1><p>Founded in 1993 by Jensen Huang.</p>";
    const middle = "<p>filler</p>".repeat(500);
    const never = "<p>NEVER_READ</p>";
    const { fetcher } = fetcherFor([bytes(lead), bytes(middle), bytes(never)], "text/html");

    const result = await fetcher.fetch(
      "https://en.wikipedia.org/wiki/Nvidia",
      { maxResponseBytes: lead.length + 10 },
      undefined,
      true,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.truncated).toBe(true);
    expect(result.byteLength).toBe(lead.length + 10);
    expect(result.rawText).toContain("Founded in 1993 by Jensen Huang.");
    expect(result.rawText).not.toContain("NEVER_READ");
  });

  it("reports a page that fits as not truncated", async () => {
    const html = "<html><body><p>short</p></body></html>";
    const { fetcher } = fetcherFor([bytes(html)], "text/html");

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: 1_000 },
      undefined,
      true,
    );

    expect(result).toMatchObject({ ok: true, truncated: false, byteLength: html.length });
  });

  it("does not cut a multi-byte character in half", async () => {
    const text = "аналитика";
    const raw = bytes(text);
    const { fetcher } = fetcherFor([raw], "text/plain");

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: raw.byteLength - 1 },
      undefined,
      true,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.truncated).toBe(true);
    expect(result.rawText).not.toContain("�");
    expect(text.startsWith(result.rawText)).toBe(true);
  });

  it("preserves text lines and collapses a large run of blank lines before the content limit", async () => {
    const text = `first  line\r\nsecond\tline\r\n \r\n${"\n".repeat(100_000)}third line`;
    const { requestPage: fetch } = fetcherFor([bytes(text)], "text/plain");
    const provider = new DuckDuckGoSearchProvider({ fetch });

    await expect(
      provider.fetchPage("https://example.com/a", { maxContentChars: 27 }),
    ).resolves.toMatchObject({
      ok: true,
      truncated: true,
      content: "first line\nsecond line\n\nthi",
    });
  });

  it("ignores a content-length that overstates a text page", async () => {
    const html = "<html><body><p>lead</p></body></html>";
    const { fetcher } = fetcherFor(
      [bytes(html)],
      "text/html",
      { count: 0 },
      {
        "content-length": "99999999",
      },
    );

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: 1_000 },
      undefined,
      true,
    );

    expect(result).toMatchObject({ ok: true, truncated: false });
  });
});

describe("WebPageFetcher size handling for binary documents", () => {
  it("still refuses an oversized document rather than truncating it", async () => {
    const { fetcher } = fetcherFor(
      [new Uint8Array(4_000), new Uint8Array(4_000)],
      "application/pdf",
    );

    const result = await fetcher.fetch(
      "https://example.com/a.pdf",
      { maxResponseBytes: 5_000 },
      isDocumentContentType,
    );

    expect(result).toMatchObject({
      ok: false,
      result: { ok: false, error: { code: "web-fetch-response-too-large" } },
    });
  });

  it("lets the PDF limit replace the size limit for a PDF content type only", async () => {
    const options = { maxResponseBytes: 5_000, maxPdfResponseBytes: 20_000 };
    const chunks = [new Uint8Array(4_000), new Uint8Array(4_000)];

    const pdf = await fetcherFor(chunks, "application/pdf").fetcher.fetch(
      "https://example.com/a.pdf",
      options,
      isDocumentContentType,
    );
    const html = await fetcherFor(chunks, "text/html").fetcher.fetch(
      "https://example.com/a",
      options,
      undefined,
      true,
    );

    expect(pdf).toMatchObject({ ok: true, byteLength: 8_000 });
    expect(html).toMatchObject({ ok: true, truncated: true, byteLength: 5_000 });
  });

  it("returns an image as bytes without decoding text and never truncates it", async () => {
    const accept = (contentType: string) => contentType === "image/png";
    const { fetcher } = fetcherFor([new Uint8Array(4_000), new Uint8Array(4_000)], "image/png");

    const whole = await fetcher.fetch("https://example.com/a.png", {}, accept, true);
    expect(whole).toMatchObject({ ok: true, rawText: "", byteLength: 8_000, truncated: false });

    const capped = await fetcher.fetch(
      "https://example.com/a.png",
      { maxResponseBytes: 5_000 },
      accept,
      true,
    );
    expect(capped).toMatchObject({
      ok: false,
      result: { error: { code: "web-fetch-response-too-large" } },
    });
  });

  it("still refuses a document whose content-length exceeds the limit", async () => {
    const { fetcher, requestPage } = fetcherFor(
      [new Uint8Array(10)],
      "application/pdf",
      { count: 0 },
      { "content-length": "99999999" },
    );

    const result = await fetcher.fetch(
      "https://example.com/a.pdf",
      { maxResponseBytes: 5_000 },
      isDocumentContentType,
    );

    expect(result).toMatchObject({
      ok: false,
      result: { ok: false, error: { code: "web-fetch-response-too-large" } },
    });
    expect(requestPage).toHaveBeenCalledTimes(1);
  });
});

describe("PDF page fetches", () => {
  it("rejects oversized PDF responses before invoking the parser", async () => {
    for (const contentType of ["application/pdf", "application/octet-stream"]) {
      const parsePages = vi.fn<PdfPageTextParser["parsePages"]>();
      const { requestPage: fetch } = fetcherFor([bytes("%PDF-"), new Uint8Array(6)], contentType);
      const provider = new DuckDuckGoSearchProvider({
        fetch,
        fetchSupportsManualRedirects: true,
        pdfParser: { parsePages },
      });

      await expect(
        provider.fetchPage("https://example.com/report.pdf", { maxResponseBytes: 10 }),
      ).resolves.toMatchObject({
        ok: false,
        error: {
          code: "web-fetch-response-too-large",
          message: "Page response exceeded the size limit.",
          retryable: false,
        },
      });
      expect(parsePages).not.toHaveBeenCalled();
    }

    const cancel = vi.fn(() => {
      throw new Error("Body cancellation failed");
    });
    const body = new ReadableStream({ cancel });
    const fetch = vi.fn(
      async () =>
        new Response(body, {
          headers: { "content-type": "application/pdf", "content-length": "11" },
        }),
    );
    const parsePages = vi.fn<PdfPageTextParser["parsePages"]>();
    const provider = new DuckDuckGoSearchProvider({ fetch, pdfParser: { parsePages } });

    await expect(
      provider.fetchPage("https://example.com/report.pdf", { maxResponseBytes: 10 }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "web-fetch-response-too-large",
        message: "Page response exceeded the size limit.",
        retryable: false,
      },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(parsePages).not.toHaveBeenCalled();
  });

  it("returns the size failure and releases the reader when overflow cancellation rejects or stalls", async () => {
    for (const cancel of [
      vi.fn(async () => {
        throw new Error("Body cancellation failed");
      }),
      vi.fn(() => new Promise<void>(() => {})),
    ]) {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes("%PDF-oversized"));
        },
        cancel,
      });
      const fetch = vi.fn(
        async () => new Response(body, { headers: { "content-type": "application/pdf" } }),
      );
      const parsePages = vi.fn<PdfPageTextParser["parsePages"]>();
      const provider = new DuckDuckGoSearchProvider({ fetch, pdfParser: { parsePages } });

      await expect(
        provider.fetchPage("https://example.com/report.pdf", { maxResponseBytes: 5 }),
      ).resolves.toMatchObject({
        ok: false,
        error: {
          code: "web-fetch-response-too-large",
          message: "Page response exceeded the size limit.",
          retryable: false,
        },
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
      expect(parsePages).not.toHaveBeenCalled();
    }
  });

  it("reads and parses no more PDFs at once than the shared limiter allows, and lets a waiting read be cancelled", async () => {
    const pdfReads = new ConcurrencyLimiter(2);
    const gates: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const parser: PdfPageTextParser = {
      async *parsePages() {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => gates.push(resolve));
        active -= 1;
        yield { pageNumber: 1, text: "Annual report" };
      },
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
      String(input).endsWith(".pdf")
        ? new Response("%PDF-", { headers: { "content-type": "application/pdf" } })
        : new Response("<p>Readable</p>", { headers: { "content-type": "text/html" } }),
    );
    const read = (host: number, signal?: AbortSignal) =>
      new DuckDuckGoSearchProvider({
        fetch,
        pdfParser: parser,
        pdfReads,
        pageFetchIntervalMs: 0,
      }).fetchPage(`https://host${host}.example.com/a.pdf`, signal ? { signal } : {});

    const reads = [0, 1, 2, 3].map((host) => read(host));
    const controller = new AbortController();
    const waiting = read(4, controller.signal);
    await settle();
    expect(gates).toHaveLength(2);
    await expect(
      new DuckDuckGoSearchProvider({ fetch, pdfReads, pageFetchIntervalMs: 0 }).fetchPage(
        "https://html.example.com/a",
      ),
    ).resolves.toMatchObject({ ok: true });
    controller.abort();
    await expect(waiting).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-cancelled", message: "Page fetch was cancelled." },
    });
    while (gates.length > 0) {
      gates.shift()!();
      await settle();
    }

    expect((await Promise.all(reads)).map((result) => result.ok)).toEqual([true, true, true, true]);
    expect(peak).toBe(2);
  });

  it("requires a configured parser, an accepted MIME type, and a PDF signature", async () => {
    const accepted = "%PDF-";
    const refused = "x%PDF-";
    const pdf = "application/pdf";
    const octetStream = "application/octet-stream";
    const cases = [
      { contentType: pdf, body: accepted, path: "/report", ok: true, manualRedirects: false },
      { contentType: "application/x-pdf", body: accepted, path: "/report", ok: true },
      { contentType: octetStream, body: accepted, path: "/Paper.PDF?download=1", ok: true },
      { contentType: octetStream, body: accepted, path: "/download?file=a.pdf", ok: false },
      {
        contentType: octetStream,
        body: accepted,
        path: "/report.pdf",
        ok: false,
        manualRedirects: false,
      },
      { contentType: octetStream, body: refused, path: "/report.pdf", ok: false },
      { contentType: pdf, body: refused, path: "/report.pdf", ok: false },
      { contentType: pdf, body: accepted, path: "/report.pdf", ok: false, parser: false },
    ];
    const unsupported = {
      ok: false,
      error: {
        code: "web-fetch-content-type",
        message: "Page content type is not supported.",
        retryable: false,
      },
    };

    for (const { contentType, body, path, ok, parser = true, manualRedirects = true } of cases) {
      const finalUrl = `https://example.com${path}`;
      const original = manualRedirects ? "https://example.com/source" : finalUrl;
      const parsePages = vi.fn(async function* () {
        yield { pageNumber: 1, text: "Annual report" };
      });
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementation(async (url) =>
          manualRedirects && url === original
            ? new Response(null, { status: 302, headers: { location: finalUrl } })
            : new Response(body, { headers: { "content-type": contentType } }),
        );
      const provider = new DuckDuckGoSearchProvider({
        fetch,
        fetchSupportsManualRedirects: manualRedirects,
        pageFetchIntervalMs: 0,
        ...(parser ? { pdfParser: { parsePages } } : {}),
      });

      const result = await provider.fetchPage(original);

      if (ok) {
        expect(result).toEqual({
          ok: true,
          url: original,
          finalUrl,
          redirects: manualRedirects ? [finalUrl] : [],
          bytes: body.length,
          content: "[page 1]\nAnnual report",
          contentType: pdf,
          truncated: false,
          pdf: { pages: 1, fileBytes: body.length, flagged: [] },
        });
        expect(parsePages).toHaveBeenCalledOnce();
        expect(new Headers(fetch.mock.lastCall?.[1]?.headers).get("accept")).toContain(pdf);
        await expect(provider.fetchMetadata(finalUrl)).resolves.toMatchObject(unsupported);
        expect(parsePages).toHaveBeenCalledOnce();
        expect(new Headers(fetch.mock.lastCall?.[1]?.headers).get("accept")).not.toContain(pdf);
      } else {
        expect(result).toMatchObject(unsupported);
        expect(parsePages).not.toHaveBeenCalled();
      }
    }
  });
});

describe("batch download budget", () => {
  it("shrinks the per-page ceiling as the batch grows, with a floor", () => {
    expect(responseBytesForBatch(1)).toBe(4_194_304);
    expect(responseBytesForBatch(2)).toBe(4_194_304);
    expect(responseBytesForBatch(4)).toBe(2_621_440);
    expect(responseBytesForBatch(8)).toBe(1_310_720);
    expect(responseBytesForBatch(10)).toBe(1_048_576);
  });

  it("keeps the worst-case bytes in flight bounded across the allowed batch sizes", () => {
    for (const pages of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      expect(responseBytesForBatch(pages) * pages).toBeLessThanOrEqual(10_485_760);
      expect(responseBytesForBatch(pages)).toBeGreaterThanOrEqual(1_048_576);
    }
  });

  it("tolerates a nonsensical page count", () => {
    expect(responseBytesForBatch(0)).toBe(4_194_304);
    expect(responseBytesForBatch(-3)).toBe(4_194_304);
  });
});

describe("truncation is opt-in per call, not inferred from content type", () => {
  it("refuses an oversized document or page instead of saving a partial file", async () => {
    const chunks = () => [bytes("a".repeat(4_000)), bytes("b".repeat(4_000))];
    const document = await fetcherFor(chunks(), "text/plain").fetcher.fetch(
      "https://example.com/dump.txt",
      { maxResponseBytes: 5_000 },
      isDocumentContentType,
    );
    const page = await fetcherFor(chunks(), "text/html").fetcher.fetch("https://example.com/a", {
      maxResponseBytes: 5_000,
    });

    for (const result of [document, page]) {
      expect(result).toMatchObject({
        ok: false,
        result: { ok: false, error: { code: "web-fetch-response-too-large" } },
      });
    }
  });
});

describe("truncation boundary arithmetic", () => {
  it("does not mark a body that ends exactly on the limit as truncated", async () => {
    const html = "<p>exactly</p>";
    const { fetcher } = fetcherFor([bytes(html)], "text/html");

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: html.length },
      undefined,
      true,
    );

    expect(result).toMatchObject({ ok: true, truncated: false, byteLength: html.length });
  });

  it("cuts inside the very first chunk when it alone exceeds the limit", async () => {
    const { fetcher } = fetcherFor([bytes("<p>lead and then a long tail</p>")], "text/html");

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: 7 },
      undefined,
      true,
    );

    expect(result).toMatchObject({ ok: true, truncated: true, byteLength: 7 });
    if (!result.ok) return;
    expect(result.rawText).toBe("<p>lead");
  });

  it("keeps a multi-byte character that ends exactly on the limit", async () => {
    const raw = bytes("аб");
    const { fetcher } = fetcherFor([raw, bytes("в")], "text/plain");

    const result = await fetcher.fetch(
      "https://example.com/a",
      { maxResponseBytes: raw.byteLength },
      undefined,
      true,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rawText).toBe("аб");
  });
});

describe("data content types", () => {
  it("accepts JSON and CSV media types and nothing else", () => {
    const data = [
      "application/json",
      "text/json",
      "application/vnd.api+json",
      "text/csv",
      "application/csv",
    ];
    const other = [
      "text/html",
      "text/plain",
      "image/png",
      "application/zip",
      "application/x-ndjson",
      "text/calendar+json",
      "",
    ];
    expect(data.filter(isDataPageContentType)).toEqual(data);
    expect(other.filter(isDataPageContentType)).toEqual([]);
  });
});
