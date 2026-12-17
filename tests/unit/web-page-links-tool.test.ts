import { onTestFinished } from "vitest";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { PageLinksTool } from "@adapters/research-tools/web/PageLinksTool";
import { loadRegisteredWebPage } from "@adapters/research-tools/web/loadRegisteredWebPage";
import { readTextPage } from "@adapters/web/pageContent";
import type { SearchProvider, WebPageFetchResult } from "@application/ports";
import { uncachedTool } from "@application/use-cases/research/thinkingToolExecution";
import { executeTool } from "@core/agent";
import type { PageLink } from "@core/web";
import { setupChatWebPages } from "../support/chatWebPages";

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
    expect(await setup(page(links)).run({})).toMatchObject({
      value: { total: 2, links: [link(1), links[1]] },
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

  it("serves the links stored with a read page, after the page is no longer reachable", async () => {
    const { pages, settings } = setupChatWebPages();
    settings.embedding = null;
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 1, 1));
    onTestFinished(() => now.mockRestore());
    const evidence = new ResearchEvidenceRegistry();
    const { resultId } = evidence.registerWebResult(
      { url, title: "Docs", snippet: "", rank: 1 },
      { callId: "search", query: "q" },
    );
    const html = '<p>Documentation</p><a href="/topic-1">Topic 1</a>';
    const fetchPage = vi.fn(async () =>
      readTextPage(
        {
          ok: true,
          url,
          finalUrl: url,
          rawText: html,
          bytes: new Uint8Array(),
          truncated: false,
          contentType: "text/html",
          byteLength: html.length,
          redirects: [],
        },
        10_000,
      ),
    );
    const deps = { provider: { search: vi.fn(), fetchPage }, evidence, webPages: pages };
    const registered = evidence.resolveWebResult(resultId)!;
    await loadRegisteredWebPage(deps, registered, {});

    fetchPage.mockRejectedValue(new Error("offline"));
    expect(await loadRegisteredWebPage(deps, registered, {})).toMatchObject({
      ok: true,
      pageLinks: [link(1)].map(({ url: address }) => ({ text: "Topic 1", url: address })),
    });
    const listed = await executeTool(new PageLinksTool(deps), {
      id: "call",
      name: "list_page_links",
      arguments: { resultId },
    });
    expect(listed).toMatchObject({ ok: true, value: { total: 1 } });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("downloads for the listing without storing the page, and counts it as an opened page", async () => {
    const { pages } = setupChatWebPages();
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const [first, second] = ["a", "b"].map((path) =>
      evidence.registerWebResult(
        { url: `${url}${path}`, title: "", snippet: "", rank: 1 },
        { callId: "search", query: "q" },
      ),
    );
    const provider: SearchProvider = { search: vi.fn(), fetchPage: async () => page([link(1)]) };
    const tool = new PageLinksTool({ provider, evidence, webPages: pages });
    const run = (resultId: string) =>
      executeTool(tool, { id: "call", name: "list_page_links", arguments: { resultId } });

    expect(await run(first.resultId)).toMatchObject({ ok: true, value: { total: 1 } });
    expect(await pages.list()).toEqual([]);
    expect(await run(second.resultId)).toMatchObject({
      ok: false,
      error: { code: "web-result-capacity" },
    });
  });

  it("serves no links stored for a page that redirected off the allowed hosts", async () => {
    const { pages } = setupChatWebPages();
    const evidence = new ResearchEvidenceRegistry();
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url, title: "", snippet: "", rank: 1 },
      { callId: "search", query: "q" },
    );
    await pages.save({
      evidenceId,
      url,
      finalUrl: "https://elsewhere.example.org/",
      title: "",
      snippet: "",
      contentType: "text/html",
      version: "stored",
      truncated: false,
      status: "read",
      text: "Documentation",
      links: [link(7)],
    });
    const provider: SearchProvider = { search: vi.fn(), fetchPage: async () => page([link(1)]) };
    const tool = new PageLinksTool({
      provider,
      evidence,
      webPages: pages,
      pageHosts: ["docs.example.com"],
    });
    expect(
      await executeTool(tool, { id: "call", name: "list_page_links", arguments: { resultId } }),
    ).toMatchObject({ ok: true, value: { links: [link(1)] } });
  });

  it("is never answered from the run's call cache", () => {
    expect(uncachedTool("list_page_links")).toBe(true);
  });

  it("passes on the failure of a page that cannot be read", async () => {
    const failure = {
      ok: false as const,
      error: { code: "web-fetch-http", message: "Page fetch returned HTTP 404.", retryable: false },
    };
    expect(await setup(failure).run({})).toMatchObject(failure);
  });
});
