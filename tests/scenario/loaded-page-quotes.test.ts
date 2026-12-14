import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { PageExtractor, SearchProvider, WebPageFetchResult } from "@application/ports";
import { citationReviewMessage } from "@application/use-cases/research/sub-agent/citationReview";
import { forcedAnswerExcerpts } from "@application/use-cases/research/sub-agent/forcedAnswerExcerpts";
import { extractEvidenceIds } from "@application/use-cases/research/thinkingToolExecution";
import { openedEvidenceIds } from "@application/sources";
import { INDEXED_PAGE_READING } from "@core/agent";
import { ageToolResults } from "@core/research";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { paragraphs } from "../support/indexedPages";

const URL = "https://example.com/report";
const QUOTE = "Tightening cut investment sharply.";
const INVENTED = "Tightening had no effect on investment.";

describe("a page loaded in an indexed run", () => {
  it("is read once for the question of the run into quotes every consumer counts as read", async () => {
    const content = `${paragraphs(30)}\n\n${QUOTE}`;
    const extract = vi.fn<PageExtractor["extract"]>(async () => ({
      passages: [INVENTED, QUOTE],
    }));
    const provider: SearchProvider = {
      search: vi.fn(),
      fetchPage: async (url): Promise<WebPageFetchResult> => ({
        ok: true,
        url,
        finalUrl: url,
        content,
        contentType: "text/plain",
        bytes: content.length,
        truncated: false,
        redirects: [],
      }),
    };
    const webPages = fakeChatWebPages();
    const run = createResearchToolRegistry(
      {
        availability: {
          searchMode: "webOnly",
          noteAccess: false,
          activeFileAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: true,
          noteMutationAccess: false,
        },
        searchProvider: provider,
        webPages,
        pageExtractor: { extract },
        pageQuestion: "What did the tightening do?",
      },
      { pageChunking: () => ({ chunkSize: 100, chunkOverlap: 0 }) },
    );
    const call = async (id: string, name: string, args: Record<string, unknown>) => {
      const execution = await run.tools.execute({ id, name, arguments: args });
      if (!execution.ok) throw new Error(execution.error.message);
      return execution.value as { pages: any[]; chunks: any[] };
    };

    const loaded = await call("first", "load_web_pages", { urls: [URL] });
    const [page] = loaded.pages;
    await call("again", "load_web_pages", { urls: [URL] });
    const [quote] = page.extracts;
    const around = await call("read", "read_index_chunk", { chunkId: quote.chunkId });
    const snapshot = run.evidence.snapshot();

    expect(page).toMatchObject({ reading: "extracts", extracts: [{ text: QUOTE }] });
    expect(page.extracts).toHaveLength(1);
    expect(quote.chunkId).not.toBe(`${quote.evidenceId}#0`);
    expect(around.chunks[0]).toMatchObject({ chunkId: quote.chunkId });
    expect(around.chunks[0].text).toContain(QUOTE);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0]![0].task).toBe("What did the tightening do?");
    expect((await webPages.get(quote.evidenceId))?.status).toBe("read");
    expect(JSON.stringify(snapshot.evidence)).not.toContain(INVENTED);
    expect(openedEvidenceIds(snapshot)).toContain(quote.evidenceId);
    expect(forcedAnswerExcerpts(snapshot).join()).toContain(QUOTE);
    expect(
      citationReviewMessage(`Claim [${quote.evidenceId}].`, snapshot, INDEXED_PAGE_READING),
    ).toBeNull();
    const result = JSON.stringify({ ok: true, ...loaded });
    expect(extractEvidenceIds(result)).toContain(quote.evidenceId);
    const aged = ageToolResults(
      [{ role: "tool", content: result.padEnd(2_000), toolCallId: "first" }],
      new Map([["first", { tool: "load_web_pages", round: 1 }]]),
      { currentRound: 9, triggerChars: 1 },
    );
    expect(aged.replacements).toEqual([]);
  });
});
