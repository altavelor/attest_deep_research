import type { PdfPageTextParser } from "@adapters/extractors";
import { readPdfPage } from "@adapters/web/pdfPage";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const data = new TextEncoder().encode("%PDF-");

describe("readPdfPage", () => {
  it("keeps page markers and bounds the result by page count and character count", async () => {
    const input = new TextEncoder().encode("junk%PDF-tail").subarray(4, 9);
    const parser = (pageCount: number): PdfPageTextParser => ({
      async *parsePages(buffer) {
        expect(new Uint8Array(buffer)).toEqual(input);
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          yield { pageNumber, text: `Text ${pageNumber}` };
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
    await expect(readPdfPage(input, parser(1), onePage.length - 1)).resolves.toMatchObject({
      ok: true,
      content: onePage.slice(0, -1),
      truncated: true,
    });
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
    await expect(readPdfPage(data, broken, 12_000)).resolves.toEqual({
      ok: false,
      error: {
        code: "web-fetch-pdf-unreadable",
        message: "The PDF could not be read.",
        retryable: false,
      },
    });
  });

  it("reports a stalled or aborted parse as a timeout", async () => {
    const parsePages = vi.fn(async function* () {
      yield await new Promise<never>(() => {});
    });
    const parser = { parsePages };
    const timeout = {
      ok: false,
      error: { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
    };

    await expect(runPastDeadline(20_000, () => readPdfPage(data, parser, 12_000))).resolves.toEqual(
      timeout,
    );

    const controller = new AbortController();
    const pending = readPdfPage(data, parser, 12_000, controller.signal);
    expect(parsePages).toHaveBeenCalledTimes(2);
    controller.abort();
    await expect(pending).resolves.toEqual(timeout);
    await expect(readPdfPage(data, parser, 12_000, controller.signal)).resolves.toEqual(timeout);
    expect(parsePages).toHaveBeenCalledTimes(2);
  });
});
