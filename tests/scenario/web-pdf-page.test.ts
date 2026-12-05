import * as obsidian from "obsidian";
import { PdfJsTextParser } from "@adapters/extractors";
import { DuckDuckGoSearchProvider } from "@adapters/web";
import { MAX_PDF_PAGES, readPdfPage } from "@adapters/web/pdfPage";
import { FetchFallbackChain } from "@application/web";

it("preserves accepted PDF text that resembles a bot check and still catches the same plain text", async () => {
  const url = "https://example.com/report.pdf";
  const challenge = "Verify you are human";
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("%PDF-", { headers: { "content-type": "application/pdf" } }),
    )
    .mockResolvedValueOnce(new Response(challenge, { headers: { "content-type": "text/plain" } }));
  const primary = new DuckDuckGoSearchProvider({
    fetch,
    pageFetchIntervalMs: 0,
    pdfParser: {
      async *parsePages() {
        yield { pageNumber: 1, text: challenge };
      },
    },
  });
  const chain = new FetchFallbackChain({ primary, fallbacks: [] });

  await expect(chain.fetchPage(url)).resolves.toMatchObject({
    ok: true,
    contentType: "application/pdf",
    content: `[page 1]\n${challenge}`,
  });
  await expect(chain.fetchPage(url)).resolves.toMatchObject({
    ok: false,
    error: {
      code: "web-fetch-blocked",
      message: "The site answered with a bot check instead of the page.",
      retryable: false,
    },
  });
});

it("stops PDF.js at the page cap before a failing next page can discard the prefix", async () => {
  const getPage = vi.fn(async (pageNumber: number) => {
    if (pageNumber > MAX_PDF_PAGES) throw new Error("The next page is unreadable");
    return { getTextContent: async () => ({ items: [{ str: `Text ${pageNumber}` }] }) };
  });
  const destroy = vi.fn(async () => {});
  const loader = vi.spyOn(obsidian, "loadPdfJs").mockResolvedValue({
    getDocument: () => ({
      promise: Promise.resolve({ numPages: MAX_PDF_PAGES + 1, getPage }),
      destroy,
    }),
    VerbosityLevel: { ERRORS: 0 },
  });

  try {
    const result = await readPdfPage(new Uint8Array(), new PdfJsTextParser(), 12_000);
    expect(result).toMatchObject({
      ok: true,
      content: expect.stringMatching(
        new RegExp(`\\[page ${MAX_PDF_PAGES}\\]\\nText ${MAX_PDF_PAGES}$`),
      ),
      truncated: true,
    });
    expect(getPage).toHaveBeenCalledTimes(MAX_PDF_PAGES);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    loader.mockRestore();
  }
});
