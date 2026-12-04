import { DuckDuckGoSearchProvider } from "@adapters/web";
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
