import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { executeTool } from "@core/agent";
import { WebFetchSectionTool } from "@adapters/research-tools/web/WebFetchSectionTool";
import { SearchProvider } from "@application/ports";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { deferred } from "../support/subAgentSessions";
import { pageFingerprint } from "@core/web";

const PAGE =
  "Intro about nothing in particular. The treaty was signed in 1815. " +
  "It ended the war between the two nations. Later trade resumed across the border.";

describe("WebFetchSectionTool", () => {
  function setup(providerText?: string) {
    const response = {
      ok: true,
      url: "https://example.com/a",
      finalUrl: "https://example.com/a",
      content: PAGE,
      contentType: "text/html",
      bytes: PAGE.length,
      truncated: false,
      redirects: [],
    };
    const fetchPage = vi.fn().mockResolvedValue(response);
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => "sec-handle" });
    const registered = evidence.registerWebResult(
      {
        url: "https://example.com/a",
        title: "A",
        snippet: "s",
        rank: 1,
        ...(providerText ? { providerText } : {}),
      },
      { callId: "search", query: "q" },
    );
    return {
      tool: new WebFetchSectionTool({ provider, evidence }),
      evidence,
      registered,
      fetchPage,
      response,
    };
  }

  it("ranks passages from the full stored page and keeps its download limit without a store", async () => {
    const direct = setup();
    const query = { resultId: direct.registered.resultId, query: "treaty" };
    const call = { id: "call", name: "fetch_web_section", arguments: query };
    await executeTool(direct.tool, call);
    expect(direct.fetchPage.mock.calls[0]![1]).toMatchObject({ maxContentChars: 48_000 });

    const { evidence, registered, fetchPage } = setup();
    const webPages = fakeChatWebPages();
    const lastSentence = `${"Details ".repeat(2_500)}were discussed.`;
    const text = `${"Filler. ".repeat(7_002)} Treaty negotiations resumed.\n\nThe meeting was in the archived chamber. ${lastSentence}`;
    await webPages.save({
      evidenceId: registered.evidenceId,
      url: registered.canonicalUrl,
      finalUrl: registered.canonicalUrl,
      title: "A",
      snippet: "s",
      text,
      version: pageFingerprint(text),
      truncated: false,
      contentType: "text/plain",
      status: "found",
    });
    const stored = new WebFetchSectionTool({
      provider: { search: vi.fn(), fetchPage },
      evidence,
      webPages,
    });
    const result = await executeTool(stored, call);

    expect(result).toMatchObject({
      ok: true,
      value: {
        sections: [expect.objectContaining({ text: expect.stringContaining("archived chamber") })],
      },
    });
    if (!result.ok) throw new Error("Expected a section.");
    const passage = result.value.sections[0]!.text;
    const offset = text.indexOf(passage);
    expect(offset).toBeGreaterThan(48_000);
    expect(passage).toContain("resumed.\n\nThe meeting");
    expect(passage.length).toBeLessThan(lastSentence.length);
    expect(evidence.snapshot().evidence[0]!.text).toContain(`[… offset ${offset} …]\n${passage}`);
    expect(fetchPage).not.toHaveBeenCalled();
    expect((await webPages.get(registered.evidenceId))?.status).toBe("read");
  });

  it("returns only passages relevant to the focused query", async () => {
    const { tool, evidence, registered } = setup();

    const execution = await executeTool(tool, {
      id: "call",
      name: "fetch_web_section",
      arguments: { resultId: registered.resultId, query: "treaty signed war", limit: 2 },
    });

    expect(execution.ok).toBe(true);
    if (!execution.ok) return;
    expect(execution.value.sections.length).toBeGreaterThan(0);
    expect(execution.value.sections[0]?.text).toContain("treaty");

    expect(execution.value.sections.every((s) => !s.text.includes("trade resumed"))).toBe(true);
    expect(execution.value.diagnostics.untrustedEvidence).toBe(true);
    expect(execution.value).not.toHaveProperty("origin");
    expect(evidence.snapshot().evidence[0]?.text).toBe(PAGE);
  });

  it("withholds sections when a parallel fetch replaces their evidence version", async () => {
    const { tool, evidence, registered, fetchPage, response } = setup();
    const older = deferred<typeof response>();
    const newer = deferred<typeof response>();
    fetchPage.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const fetchSection = (id: string) =>
      executeTool(tool, {
        id,
        name: "fetch_web_section",
        arguments: { resultId: registered.resultId, query: "treaty" },
      });

    const oldRead = fetchSection("older");
    const newRead = fetchSection("newer");
    const newText = "The new treaty replaced the old accord.";
    older.resolve(response);
    newer.resolve({ ...response, content: newText, bytes: newText.length });

    const [oldResult, newResult] = await Promise.all([oldRead, newRead]);
    expect(oldResult).toMatchObject({
      ok: true,
      value: { sections: [], diagnostics: { sectionCount: 0 } },
    });
    expect(newResult).toMatchObject({ ok: true, value: { sections: [{ text: newText }] } });
    expect(evidence.snapshot().evidence[0]?.text).toBe(newText);
  });

  it("upgrades evidence and identifies the provider text used for a section", async () => {
    const { tool, evidence, registered, fetchPage } = setup(PAGE.repeat(10));
    fetchPage.mockResolvedValueOnce({
      ok: false,
      error: { code: "web-fetch-http", message: "Page fetch returned HTTP 403.", retryable: false },
    });
    const execution = await executeTool(tool, {
      id: "call",
      name: "fetch_web_section",
      arguments: { resultId: registered.resultId, query: "treaty", limit: 2 },
    });
    expect(execution).toMatchObject({
      ok: true,
      value: {
        origin: "search-provider",
        directFetchError: "web-fetch-http",
        hint: expect.stringContaining("it may be incomplete"),
        sections: expect.arrayContaining([
          expect.objectContaining({ text: expect.stringContaining("treaty") }),
        ]),
      },
    });
    expect(evidence.snapshot().evidence[0]?.text).toContain("treaty");
  });

  it("passes cancellation to the provider and keeps late text out of evidence", async () => {
    const { tool, evidence, registered, fetchPage, response } = setup();
    const controller = new AbortController();
    fetchPage.mockImplementationOnce(async (_url, options) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort();
      return response;
    });

    const result = await executeTool(
      tool,
      {
        id: "call",
        name: "fetch_web_section",
        arguments: { resultId: registered.resultId, query: "treaty" },
      },
      { signal: controller.signal },
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "web-fetch-cancelled", message: "Page fetch was cancelled." },
    });
    expect(evidence.snapshot().evidence[0]?.text).toBe("s");
  });

  it("rejects an unregistered resultId", async () => {
    const { tool } = setup();
    await expect(
      executeTool(tool, {
        id: "call",
        name: "fetch_web_section",
        arguments: { resultId: "missing", query: "treaty", limit: 2 },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "unknown-web-result" } });
  });
});
