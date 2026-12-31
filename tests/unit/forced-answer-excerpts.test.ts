import type { ResearchEvidenceSnapshot } from "@application/sources/evidence";
import {
  FORCED_ANSWER_EVIDENCE_CHARS,
  forcedAnswerExcerpts,
} from "@application/use-cases/research/sub-agent/forcedAnswerExcerpts";
import { MAX_PAGE_EVIDENCE_CHARS, PAGE_SET_LIMITS } from "@core/web";
import { markdownSource, mcpWebSource, retrieved, webSource } from "../support/factories";

function page(id: string, text: string, opened = true) {
  return retrieved(
    id,
    { ...webSource(`https://example.com/${id}`), wasContentFetched: opened },
    text,
  );
}

function excerpts(evidence: ResearchEvidenceSnapshot["evidence"]) {
  return forcedAnswerExcerpts({ evidence, citations: [], provenance: [] });
}

function excerptText(excerpt: string): string {
  return excerpt.slice(excerpt.indexOf("\n") + 1);
}

describe("forcedAnswerExcerpts", () => {
  it("carries a finding deep in one of five opened pages and caps a long page and note", () => {
    const table = "Allowable cut: 500. Actual harvest: 375.";
    const firstPage = "x".repeat(3_501) + table;
    const longPage = "y".repeat(PAGE_SET_LIMITS.full.evidenceChars);
    const longNote = retrieved(
      "note",
      markdownSource("Notes/A.md"),
      "n".repeat(MAX_PAGE_EVIDENCE_CHARS + 1),
    );

    const opened = [
      page("page-1", firstPage),
      page("page-2", "second page"),
      page("page-3", "third page"),
      page("page-4", "fourth page"),
      page("page-5", longPage + "outside page cap"),
    ];

    const result = forcedAnswerExcerpts(
      { evidence: opened, citations: [], provenance: [] },
      FORCED_ANSWER_EVIDENCE_CHARS,
      "full",
    );

    expect(result[0]).toBe(`[page-1] Example — https://example.com/page-1\n${firstPage}`);
    expect(excerptText(result[4])).toBe(longPage);
    expect(excerptText(excerpts(opened)[4]!)).toHaveLength(MAX_PAGE_EVIDENCE_CHARS);
    expect(excerptText(excerpts([longNote])[0]!)).toHaveLength(MAX_PAGE_EVIDENCE_CHARS);
  });

  it("keeps short index chunks whole and apportions both text budgets in source order", () => {
    const longPage = "x".repeat(MAX_PAGE_EVIDENCE_CHARS);
    const shortChunks = Array.from({ length: 3 }, (_, index) =>
      retrieved(`index-${index}`, markdownSource("Forest data.md"), String(index).repeat(800)),
    );
    const unreadHits = Array.from({ length: 19 }, (_, index) =>
      page(`hit-${index}`, "h".repeat(501), false),
    );

    const result = excerpts([
      page("loaded-only", "", false),
      ...unreadHits,
      page("below-floor", longPage),
      ...shortChunks,
      ...Array.from({ length: 31 }, (_, index) => page(`opened-${index}`, longPage)),
      page("hit-short", "s".repeat(480), false),
      page("hit-no-room", "n".repeat(500), false),
      page("hit-fits", "f".repeat(20), false),
    ]);

    expect(result.slice(0, 3)).toEqual(
      shortChunks.map((chunk) => `[${chunk.id}] Forest data.md\n${chunk.text}`),
    );
    expect(result[3]).toBe(
      `[opened-0] Example — https://example.com/opened-0\n${"x".repeat(1_535)}`,
    );
    expect(result[34]).toBe(`[hit-0] Example — https://example.com/hit-0\n${"h".repeat(500)}`);
    expect(
      result.some((excerpt) => /^\[(loaded-only|below-floor|hit-no-room)\]/.test(excerpt)),
    ).toBe(false);
    expect(result.at(-1)).toBe(
      `[hit-fits] Example — https://example.com/hit-fits\n${"f".repeat(20)}`,
    );
    expect(result.reduce((total, excerpt) => total + excerptText(excerpt).length, 0)).toBe(
      FORCED_ANSWER_EVIDENCE_CHARS,
    );
  });

  it("shrinks the opened-document share with the evidence budget and keeps the search-hit share", () => {
    const longPage = "x".repeat(MAX_PAGE_EVIDENCE_CHARS);
    const hits = Array.from({ length: 20 }, (_, index) =>
      page(`hit-${index}`, "h".repeat(500), false),
    );

    const result = forcedAnswerExcerpts(
      { evidence: [page("opened", longPage), ...hits], citations: [], provenance: [] },
      12_000,
    );

    expect(result.map((excerpt) => excerptText(excerpt).length)).toEqual([
      2_000,
      ...hits.map(() => 500),
    ]);
  });

  it("heads an MCP excerpt with the providing server and the address it claimed", () => {
    const result = excerpts([
      retrieved("mcp-1", mcpWebSource({ claimedUrl: "https://example.com/p" }), "Plan: 40."),
      retrieved("mcp-2", mcpWebSource({ serverId: "mcp-9" }), "Plan: 50."),
      retrieved("mcp-3", { ...mcpWebSource(), mcp: undefined }, "Plan: 60."),
    ]);

    expect(result.map((excerpt) => excerpt.split("\n")[1])).toEqual([
      "[mcp-1] https://example.com/p — provided by MCP server CRM, claimed address https://example.com/p",
      "[mcp-2] CRM › get_client — provided by MCP server CRM",
      "[mcp-3] Client record — provided by an MCP server",
    ]);
  });
});
