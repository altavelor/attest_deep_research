import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { PageLinksTool } from "@adapters/research-tools/web/PageLinksTool";
import type { SearchProvider, WebPageFetchResult } from "@application/ports";
import { executeTool } from "@core/agent";
import type { PageLink } from "@core/web";

const url = "https://docs.example.com/";

function setup(result: WebPageFetchResult, pageHosts?: string[]) {
  const evidence = new ResearchEvidenceRegistry({ createHandle: () => "handle" });
  const { resultId } = evidence.registerWebResult(
    { url, title: "Docs", snippet: "", rank: 1 },
    { callId: "search", query: "q" },
  );
  const provider: SearchProvider = { search: vi.fn(), fetchPage: async () => result };
  const tool = new PageLinksTool({ provider, evidence, ...(pageHosts ? { pageHosts } : {}) });
  const run = (args: Record<string, unknown>) =>
    executeTool(tool, {
      id: "call",
      name: "list_page_links",
      arguments: { resultId, ...args },
    }) as Promise<any>;
  return { run, resultId };
}

const page = (pageLinks?: PageLink[]): WebPageFetchResult => ({
  ok: true,
  url,
  finalUrl: url,
  content: "Documentation",
  contentType: "text/html",
  bytes: 13,
  truncated: false,
  redirects: [],
  ...(pageLinks ? { pageLinks } : {}),
});
const link = (at: number): PageLink => ({ text: `Topic ${at}`, url: `${url}topic-${at}` });

describe("list_page_links", () => {
  it("lists the links of a page in parts of 40 and narrows them by every word of the query", async () => {
    const links = Array.from({ length: 41 }, (_, at) => link(at));
    const { run, resultId } = setup(page(links));

    expect(await run({})).toEqual({
      ok: true,
      value: {
        resultId,
        url,
        total: 41,
        matched: 41,
        links: links.slice(0, 40),
        nextOffset: 40,
        untrustedEvidence: true,
      },
    });
    expect(await run({ offset: 40 })).toMatchObject({
      value: { links: [link(40)], nextOffset: null },
    });
    expect(await run({ query: "TOPIC topic-17" })).toMatchObject({
      value: { total: 41, matched: 1, links: [link(17)] },
    });
  });

  it("bounds one part by size", async () => {
    const wide = Array.from({ length: 20 }, (_, at) => ({
      text: "t".repeat(120),
      url: `${url}${"p".repeat(400)}${at}`,
    }));
    const listed = await setup(page(wide)).run({});
    expect(listed.value.links.length).toBeGreaterThan(5);
    expect(JSON.stringify(listed.value.links).length).toBeLessThan(6_100);
    expect(listed.value.nextOffset).toBe(listed.value.links.length);
  });

  it("shows only public addresses on the hosts the run may open", async () => {
    const links = [
      link(1),
      { text: "Elsewhere", url: "https://other.example.org/" },
      { text: "Local", url: "http://127.0.0.1/" },
    ];
    expect(await setup(page(links), ["docs.example.com"]).run({})).toMatchObject({
      value: { total: 1, links: [link(1)] },
    });
    expect(await setup(page()).run({})).toMatchObject({
      value: { total: 0, links: [], hint: "No links are kept for this page." },
    });
  });

  it.each([
    [{ extra: 1 }, "unknown-property", "Unknown property: extra."],
    [{ resultId: " " }, "invalid-result-id", "A valid resultId is required."],
    [{ query: 7 }, "invalid-query", "query must be a string of at most 120 chars."],
    [{ offset: -1 }, "invalid-offset", "offset must be a non-negative integer."],
  ])("refuses %j with %s", async (args, code, message) => {
    expect(await setup(page()).run(args)).toMatchObject({ ok: false, error: { code, message } });
  });

  it("passes on the failure of a page that cannot be read", async () => {
    const failure = {
      ok: false as const,
      error: { code: "web-fetch-http", message: "Page fetch returned HTTP 404.", retryable: false },
    };
    expect(await setup(failure).run({})).toMatchObject(failure);
  });
});
