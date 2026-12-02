import { MainBranchRunner } from "@application/use-cases/research/deep-research";
import {
  claimsField,
  countCitedUnreadWebSources,
  unreadWebSources,
} from "@application/use-cases/research/deep-research/branchRunner";
import { ResearchRegistry, pendingResearch } from "../support/deepResearch";
import { markdownSource, retrieved, webSource } from "../support/factories";

const gatherWork = {
  workId: "w-1",
  branchId: "branch-1",
  cycle: 1,
  kind: "gather" as const,
  task: "T",
};

describe("claims of a branch finding", () => {
  it("checks a quote against every passage of a source and gives none to other works or plain text", () => {
    const text = 'Found.\nKEY CLAIMS\n- Tides rise [s1r1] || "The second passage of the page."';
    const passages = [
      { token: "s1r1", text: "The first passage of the page." },
      { token: "s1r1", text: "The second passage of the page." },
    ];

    expect(claimsField(gatherWork, text, passages).claims).toEqual([
      { text: "Tides rise", citationTokens: ["s1r1"], quote: "The second passage of the page." },
    ]);
    expect(claimsField({ ...gatherWork, kind: "test" }, text, passages)).toEqual({});
    expect(claimsField(gatherWork, "Found [s1r1].", passages)).toEqual({});
  });

  it("reads the claims of a main run under the registry ids, from the end of an answer that is cut", async () => {
    const note = retrieved("chunk-note-1", markdownSource("a.md"), "The moon causes the tides.");
    const registry = new ResearchRegistry();
    const runner = new MainBranchRunner({
      engine: {
        run: async () => ({
          answerText: `${"x".repeat(30_000)}\n\nKEY CLAIMS\n- Moon [${note.id}] || "The moon causes the tides."`,
          snapshot: { evidence: [note], citations: [], provenance: [] },
        }),
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: registry.finalizeAnswer,
    });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 2, searches: 2 };

    const finding = await runner.run(gatherWork, allocation, new AbortController().signal);

    expect(finding.text).toHaveLength(30_000);
    expect(finding.claims).toEqual([
      {
        text: "Moon",
        citationTokens: ["source-1:revision-1"],
        quote: "The moon causes the tides.",
      },
    ]);
  });
});

describe("unread web sources of a branch", () => {
  it("keeps at most five distinct addresses within the length bound and drops opened pages", () => {
    const page = (id: string, url: string) => retrieved(id, webSource(url), "Body");
    const evidence = [
      page("opened", "https://e.test/opened"),
      page("long", `https://e.test/${"x".repeat(500)}`),
      ...Array.from({ length: 7 }, (_, index) => page(`p-${index}`, `https://e.test/${index}`)),
      page("again", "https://e.test/0"),
    ];
    const urls = unreadWebSources(
      {
        evidence,
        citations: [],
        provenance: [{ evidenceId: "opened", calls: [{ callId: "c", tool: "fetch_web_page" }] }],
      },
      new Set(),
    );
    expect(urls).toEqual([0, 1, 2, 3, 4].map((index) => `https://e.test/${index}`));
  });
});

describe("cited unread web sources of a branch", () => {
  it("counts only the cited pages that were never opened, beyond the bound of the listed addresses", () => {
    const page = (id: string, url: string) => retrieved(id, webSource(url), "Body");
    const evidence = [
      page("opened", "https://e.test/opened"),
      ...Array.from({ length: 7 }, (_, index) => page(`p-${index}`, `https://e.test/${index}`)),
    ];
    const snapshot = {
      evidence,
      citations: [],
      provenance: [
        { evidenceId: "opened", calls: [{ callId: "c", tool: "fetch_web_page" as const }] },
      ],
    };
    const cited = new Set(["opened", "p-0", "p-6", "p-9"]);

    expect(countCitedUnreadWebSources(snapshot, cited)).toBe(2);
    expect(unreadWebSources(snapshot, cited)).toHaveLength(5);
    expect(countCitedUnreadWebSources(snapshot, new Set())).toBe(0);
  });
});
