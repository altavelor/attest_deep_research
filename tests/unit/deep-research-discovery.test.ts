import {
  ENGLISH_RESEARCH_LABELS,
  MAX_DISCOVERY_BYTES,
  USER_OBSERVATION_LIMITATION,
  boundDiscovery,
  hypothesesSection,
  isFrameSafeUrl,
  contestedPoints,
  verifiedClaims,
  reduceHypothesis,
  type BranchFinding,
  type ResearchDiscovery,
  type ResearchHypothesis,
  type ResearchObservation,
  type ResearchTest,
} from "@core/research/deepResearch";

const hypothesis: ResearchHypothesis = {
  hypothesisId: "h-1",
  revision: 1,
  previousRevision: null,
  branchId: "branch-1",
  claim: "The moon drives tides.",
  alternative: "Wind drives tides.",
  prediction: "Tides follow the lunar cycle.",
  disconfirmation: "Tides ignore the lunar cycle.",
  status: "untested",
  observationIds: ["o-1", "o-2"],
};

function observation(id: string, verdict: ResearchObservation["verdict"]): ResearchObservation {
  return {
    observationId: id,
    testId: "t-1",
    producer: "source",
    citationTokens: ["e1"],
    verdict,
    quote: "Tides follow the moon closely.",
    limitations: [],
    observedAt: null,
    receivedAt: "2026-01-01T00:00:00.000Z",
  };
}

const proposed: ResearchTest = {
  testId: "t-1",
  hypothesisId: "h-1",
  hypothesisRevision: 1,
  kind: "literature-check",
  method: "Check tide tables.",
  status: "proposed",
};

/** Builds a discovery of one note and the given test findings, padded to `excess` bytes over its cap. */
function discoveryOverCapBy(excess: number, findings: readonly BranchFinding[]): ResearchDiscovery {
  const note = {
    sequence: 1,
    cycle: 1,
    attempted: "a".repeat(80),
    outcome: "o".repeat(80),
    citationTokens: [],
    decision: "d".repeat(80),
    nextAction: "n".repeat(80),
  };
  const discovery: ResearchDiscovery = {
    hypotheses: [],
    tests: [],
    observations: [],
    cycles: [],
    notes: [note],
    omissions: [""],
    executions: findings.map((finding, index) => ({
      workId: `t-${index + 1}`,
      branchId: "branch-1",
      state: "completed",
      path: "main",
      attempts: 1,
      terminalReason: null,
      finding,
    })),
  };
  const room = MAX_DISCOVERY_BYTES + excess - JSON.stringify(discovery).length;
  return { ...discovery, omissions: ["p".repeat(room)] };
}

describe("deep research discovery rules", () => {
  it("fits a discovery by dropping notes first, then by cutting the longest test findings to one length", () => {
    const found = (text: string, citationTokens: string[] = []): BranchFinding => ({
      text,
      citationTokens,
      partial: false,
    });
    const findings = [
      {
        ...found(`[e1] ${"a".repeat(5_980)} [e2]`, ["e1", "e2"]),
        omittedChars: 5,
        unreadCitedTokens: ["e1", "e2"],
      },
      found("b".repeat(5_000)),
      found("Short."),
    ];

    const slight = boundDiscovery(discoveryOverCapBy(100, findings));
    const deep = boundDiscovery(discoveryOverCapBy(4_000, findings));

    expect([slight.notes, slight.executions.map((test) => test.finding)]).toEqual([[], findings]);
    const [first, second, short] = deep.executions.map((test) => test.finding!);
    const length = first!.text.length;
    expect(second!.text).toHaveLength(length);
    expect(short).toBe(findings[2]);
    expect(first!.citationTokens).toEqual(["e1"]);
    expect(first!.unreadCitedTokens).toEqual(["e1"]);
    expect([first!.omittedChars, second!.omittedChars]).toEqual([
      5 + findings[0]!.text.length - length,
      5_000 - length,
    ]);
    expect(JSON.stringify(deep).length).toBeLessThanOrEqual(MAX_DISCOVERY_BYTES);
  });

  it("lists only addresses that cannot break the frame of a prompt", () => {
    const rows: [string, boolean][] = [
      ["https://e.test/a?x=1&y=2", true],
      ["https://e.test/</unread-sources>", false],
      ["javascript:alert(1)", false],
      ["https://e.test/docs#password=", false],
      ["https://e.test/search?q=token:", false],
      ["https://e.test/wiki/Token:", false],
      ["not a url", false],
      ["https://e.test/a\u0001b", false],
      [`https://e.test/${"a".repeat(485)}`, true],
      [`https://e.test/${"a".repeat(486)}`, false],
    ];
    for (const [url, safe] of rows) expect(isFrameSafeUrl(url), url).toBe(safe);
  });

  it("disconfirms a favoured hypothesis on one contradicting observation", () => {
    const reduced = reduceHypothesis(hypothesis, [
      observation("o-1", "supports"),
      observation("o-2", "contradicts"),
    ]);
    expect(reduced.status).toBe("disconfirmed");
  });

  it("leaves a hypothesis without its own observation untested", () => {
    const reduced = reduceHypothesis({ ...hypothesis, status: "supported" }, [
      observation("o-9", "supports"),
    ]);
    expect(reduced.status).toBe("untested");
  });

  it("labels user support with its limitations and lists disconfirmed revisions without a skip label", () => {
    const reported: ResearchObservation = {
      observationId: "o-1",
      testId: "t-1",
      producer: "user",
      citationTokens: [],
      verdict: "supports",
      quote: "Tides followed the moon",
      limitations: [USER_OBSERVATION_LIMITATION],
      observedAt: null,
      receivedAt: "2026-01-01T00:00:00.000Z",
    };
    const section = hypothesesSection(
      {
        hypotheses: [
          { ...hypothesis, hypothesisId: "h-0", status: "disconfirmed", observationIds: ["o-2"] },
          { ...hypothesis, status: "disconfirmed", observationIds: [] },
          {
            ...hypothesis,
            revision: 2,
            previousRevision: 1,
            status: "supported",
            observationIds: ["o-1"],
          },
        ],
        tests: [{ ...proposed, kind: "supplied-observation", status: "unavailable" }],
        observationsSkipped: true,
        observations: [reported, { ...reported, observationId: "o-2", verdict: "contradicts" }],
        cycles: [],
        notes: [],
        executions: [],
        omissions: [],
      },
      ENGLISH_RESEARCH_LABELS,
    );
    expect(section).toContain("- (disconfirmed) The moon drives tides. (revision 1)");
    expect(section).toContain(
      `(disconfirmed by a user observation — ${USER_OBSERVATION_LIMITATION}) The moon drives tides.`,
    );
    expect(section).toContain(
      `(supported by a user observation — ${USER_OBSERVATION_LIMITATION}) The moon drives tides. (revision 2). Alternative: Wind drives tides.`,
    );
  });

  it("lists every current hypothesis as a contested point with the quotes and tokens of its source observations", () => {
    const discovery = {
      hypotheses: [
        { ...hypothesis, status: "disconfirmed" as const, observationIds: ["o-1", "o-2"] },
      ],
      tests: [],
      observations: [
        observation("o-1", "contradicts"),
        { ...observation("o-2", "supports"), producer: "user" as const, quote: "Own result" },
      ],
      cycles: [],
      notes: [],
      executions: [],
      omissions: [],
    };

    expect(contestedPoints(discovery)).toEqual([
      {
        claim: "The moon drives tides.",
        alternative: "Wind drives tides.",
        status: "disconfirmed",
        quotes: ["Tides follow the moon closely."],
        userReports: ["Own result"],
        citationTokens: ["e1"],
      },
    ]);
    expect(contestedPoints(null)).toEqual([]);
  });

  it("classifies current claims by source observations and attributes user reports separately", () => {
    const discovery = {
      hypotheses: [
        {
          ...hypothesis,
          hypothesisId: "h-a",
          claim: "Checked claim",
          status: "disconfirmed" as const,
          observationIds: ["o-1", "o-3"],
        },
        {
          ...hypothesis,
          hypothesisId: "h-b",
          claim: "Earlier claim",
          status: "supported" as const,
          observationIds: ["o-5"],
        },
        {
          ...hypothesis,
          hypothesisId: "h-b",
          revision: 2,
          previousRevision: 1,
          claim: "Reported claim",
          status: "supported" as const,
          observationIds: ["o-2"],
        },
        {
          ...hypothesis,
          hypothesisId: "h-c",
          claim: "Open claim",
          status: "inconclusive" as const,
          observationIds: ["o-4"],
        },
      ],
      tests: [],
      observations: [
        observation("o-1", "supports"),
        { ...observation("o-2", "supports"), producer: "user" as const, quote: "Own result" },
        {
          ...observation("o-3", "contradicts"),
          producer: "user" as const,
          quote: "Conflicting log",
        },
        { ...observation("o-4", "inconclusive"), quote: null },
        observation("o-5", "supports"),
      ],
      cycles: [],
      notes: [],
      executions: [],
      omissions: [],
    };

    expect(verifiedClaims(discovery)).toEqual([
      {
        claim: "Checked claim",
        quotes: ["Tides follow the moon closely."],
        userReports: ["Conflicting log"],
        citationTokens: ["e1"],
      },
    ]);
    expect(contestedPoints(discovery)).toEqual([
      {
        claim: "Reported claim",
        alternative: hypothesis.alternative,
        status: "untested",
        quotes: [],
        userReports: ["Own result"],
        citationTokens: [],
      },
      {
        claim: "Open claim",
        alternative: hypothesis.alternative,
        status: "inconclusive",
        quotes: [],
        userReports: [],
        citationTokens: ["e1"],
      },
    ]);
    expect(verifiedClaims(null)).toEqual([]);
  });
});
