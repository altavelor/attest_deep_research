import type { PdfPageTextParser } from "@adapters/extractors";
import { readPdfPage } from "@adapters/web/pdfPage";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const data = new TextEncoder().encode("%PDF-");

describe("readPdfPage", () => {
  it("keeps page markers and stops at the page or character limit", async () => {
    const input = new TextEncoder().encode("junk%PDF-tail").subarray(4, 9);
    const parser = (pageCount: number, text = "Text"): PdfPageTextParser => ({
      async *parsePages(buffer) {
        expect(new Uint8Array(buffer)).toEqual(input);
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          yield { pageNumber, text: `${text} ${pageNumber}`, hasMore: pageNumber < pageCount };
        }
      },
    });

    const long = await readPdfPage(input, parser(201), 12_000);
    expect(long).toMatchObject({ ok: true, truncated: true });
    if (!long.ok) return;
    expect(long.content).toMatch(/^\[page 1\]\nText 1\n\n\[page 2\]\nText 2/);
    expect(long.content).toMatch(/\[page 200\]\nText 200$/);
    await expect(readPdfPage(input, parser(200), 12_000)).resolves.toMatchObject({
      ok: true,
      truncated: false,
    });

    const onePage = "[page 1]\nText 1";
    await expect(readPdfPage(input, parser(1), onePage.length)).resolves.toMatchObject({
      ok: true,
      content: onePage,
      truncated: false,
    });
    await expect(readPdfPage(input, parser(2), onePage.length)).resolves.toMatchObject({
      ok: true,
      content: onePage,
      truncated: true,
    });
    await expect(readPdfPage(input, parser(2), onePage.length + 3)).resolves.toMatchObject({
      ok: true,
      content: onePage,
      truncated: true,
    });
    await expect(readPdfPage(input, parser(1), "[page 1]\n".length)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "web-fetch-empty-content",
        message: "The PDF text could not fit within the size limit.",
        retryable: false,
      },
    });
    await expect(readPdfPage(input, parser(1), onePage.length - 1)).resolves.toMatchObject({
      ok: true,
      content: onePage.slice(0, -1),
      truncated: true,
    });
    await expect(
      readPdfPage(input, parser(1, "A😀"), "[page 1]\nA!".length),
    ).resolves.toMatchObject({
      ok: true,
      content: "[page 1]\nA",
      truncated: true,
    });

    const forging: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "  [page 7]\r\nsee [page 8]\n[page 9] tail " };
      },
    };
    const cut = "[page 1]\n[page 7]\r\nsee [page 8]\n[page 9]".length;
    await expect(readPdfPage(input, forging, cut)).resolves.toMatchObject({
      content: "[page 1]\n(page 7)\r\nsee [page 8]\n(page 9)",
    });

    const unknownTail: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "Text 1" };
        throw new Error("Reading another page failed");
      },
    };
    for (const room of [onePage.length, onePage.length + 3]) {
      await expect(readPdfPage(input, unknownTail, room)).resolves.toMatchObject({
        ok: true,
        content: onePage,
        truncated: true,
      });
    }
  });

  it("distinguishes a missing text layer from a failed parse", async () => {
    const empty: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: " \n " };
      },
    };
    const broken: PdfPageTextParser = {
      async *parsePages() {
        throw new Error("Invalid PDF");
      },
    };

    await expect(readPdfPage(data, empty, 12_000)).resolves.toEqual({
      ok: false,
      error: {
        code: "web-fetch-empty-content",
        message: "The PDF has no text layer.",
        retryable: false,
      },
    });
    await expect(
      readPdfPage(data, empty, 12_000, undefined, { acceptNoText: true }),
    ).resolves.toEqual({
      ok: true,
      content: "[page 1]\n(no text layer)",
      truncated: false,
      pdf: { pages: 1, fileBytes: 5, flagged: [{ page: 1, reasons: ["text-gap"] }], noText: true },
    });
    await expect(
      readPdfPage(data, empty, 5, undefined, { acceptNoText: true }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "web-fetch-empty-content",
        message: "The PDF text could not fit within the size limit.",
      },
    });
    await expect(readPdfPage(data, broken, 12_000)).resolves.toEqual({
      ok: false,
      error: {
        code: "web-fetch-pdf-unreadable",
        message: "The PDF could not be read.",
        retryable: false,
      },
    });
  });

  it("returns the pages whose text cannot be read with the text it keeps", async () => {
    const parser: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "a".repeat(300), hasMore: true };
        yield { pageNumber: 2, text: " ", hasMore: true };
        yield { pageNumber: 3, text: `${"\uFFFD".repeat(31)}${"a".repeat(270)}`, hasMore: false };
      },
    };

    const result = await readPdfPage(data, parser, 12_000);

    expect(result).toMatchObject({
      ok: true,
      pdf: {
        pages: 3,
        fileBytes: 5,
        flagged: [
          { page: 2, reasons: ["text-gap"] },
          { page: 3, reasons: ["garbled-text"] },
        ],
      },
    });
    if (result.ok) expect(result.content).not.toContain("[page 2]");
  });

  it("lists the pages of a scan up to the size limit, whole when they fit exactly", async () => {
    const scan: PdfPageTextParser = {
      async *parsePages() {
        yield { pageNumber: 1, text: "", hasMore: true };
        yield { pageNumber: 2, text: "", hasMore: false };
      },
    };
    const whole = "[page 1]\n(no text layer)\n\n[page 2]\n(no text layer)";
    const read = (maxContentChars: number) =>
      readPdfPage(data, scan, maxContentChars, undefined, { acceptNoText: true });

    await expect(read(whole.length)).resolves.toMatchObject({ content: whole, truncated: false });
    await expect(read(whole.length - 1)).resolves.toMatchObject({
      content: "[page 1]\n(no text layer)",
      truncated: true,
    });
  });

  it("reports a stalled or aborted parse as a timeout", async () => {
    const parsePages = vi.fn(async function* (_data: ArrayBuffer, _signal?: AbortSignal) {
      yield await new Promise<never>(() => {});
    });
    const parser = { parsePages };
    const timeout = {
      ok: false,
      error: { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
    };

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const settled = vi.fn();
      const expired = readPdfPage(data, parser, 12_000);
      void expired.then(settled);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledOnce();
      await expect(expired).resolves.toEqual(timeout);
      expect(parsePages.mock.calls[0]?.[1]?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    const controller = new AbortController();
    const pending = readPdfPage(data, parser, 12_000, controller.signal);
    expect(parsePages).toHaveBeenCalledTimes(2);
    controller.abort();
    await expect(pending).resolves.toEqual(timeout);
    expect(parsePages.mock.calls[1]?.[1]?.aborted).toBe(true);
    await expect(readPdfPage(data, parser, 12_000, controller.signal)).resolves.toEqual(timeout);
    expect(parsePages).toHaveBeenCalledTimes(2);
  });
});
