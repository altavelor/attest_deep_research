import {
  validateResearchSection,
  type ResearchDiscovery,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchRequest } from "@application/contracts/research";
import { collectAsync } from "../support/async";
import {
  BranchModelRounds,
  MemoryResearchState,
  PlanAndReportModel,
  ResearchRegistry,
  deepResearchService,
} from "../support/deepResearch";
import { fixedNow, markdownSource, retrieved } from "../support/factories";
import { FakeRetriever } from "../support/researchFakes";

const CLAIM = "The moon drives tides";
const DAY = 24 * 3_600_000;

const hypothesis = {
  hypothesisId: "h-1",
  revision: 1,
  previousRevision: null,
  branchId: "branch-1",
  claim: CLAIM,
  alternative: "Wind drives tides",
  prediction: "Tides follow the lunar cycle",
  disconfirmation: "Tides ignore the lunar cycle",
  status: "untested" as const,
  observationIds: [],
};

function aged(state: ResearchState): ResearchState["plan"] {
  return { ...state.plan!, approvedAt: fixedNow().toISOString() };
}

function storedDiscovery(
  kind: "literature-check" | "supplied-observation",
  decision: "continue" | "await-observation",
): ResearchDiscovery {
  return {
    hypotheses: [hypothesis],
    tests: [
      {
        testId: "t-1",
        hypothesisId: "h-1",
        hypothesisRevision: 1,
        kind,
        method: "Compare tide times with the moon",
        status: kind === "literature-check" ? "proposed" : "awaiting-input",
      },
    ],
    observations: [],
    cycles: [{ ordinal: 1, workIds: [], decision, reason: "Gathered" }],
    notes: [],
    executions:
      kind === "literature-check"
        ? [
            {
              workId: "t-1",
              branchId: "branch-1",
              state: "pending",
              path: null,
              attempts: 0,
              finding: null,
              terminalReason: null,
            },
          ]
        : [],
    omissions: [],
  };
}

async function gathered(model: PlanAndReportModel, registry: ResearchRegistry) {
  const port = new MemoryResearchState();
  const answer = (request: Omit<ResearchRequest, "mode">) =>
    collectAsync(
      deepResearchService(model, {
        retriever: new FakeRetriever({
          chunks: [
            retrieved(
              "chunk-tides-1",
              markdownSource("Notes/tides.md"),
              "The moon pulls the oceans and causes tides twice a day.",
            ),
          ],
          citations: [],
          usedFallback: false,
        }),
        modelRound: new BranchModelRounds(),
        now: () => new Date(fixedNow().getTime() + 30 * DAY),
      }).answer({
        ...request,
        mode: "deep-research",
        finalizeAnswer: registry.finalizeAnswer,
        resolveEvidence: registry.resolveEvidence,
      }),
    );
  await answer({ question: "Tides?", researchState: port });
  const pending = port.commits.at(-1)!;
  const approve = {
    type: "decision" as const,
    decision: {
      researchId: pending.researchId,
      decisionId: pending.pending!.decisionId,
      expectedRevision: pending.revision,
      payload: { action: "approve" },
    },
  };
  await answer({ question: "Approve", researchState: port, research: approve });
  return { finished: port.commits.at(-1)!, answer };
}

function stored(state: ResearchState): MemoryResearchState {
  const read = validateResearchSection(
    JSON.parse(JSON.stringify({ schema: 1, active: state, history: [] })),
  );
  expect(read.ok ? "ok" : read.message).toBe("ok");
  const port = new MemoryResearchState();
  if (read.ok) port.commits.push(read.value.active!);
  return port;
}

describe("stored hypothesis research", () => {
  it("continues a research stored while testing hypotheses to a report holding its contested point", async () => {
    const model = new PlanAndReportModel();
    const { finished, answer } = await gathered(model, new ResearchRegistry());
    const port = stored({
      ...finished,
      phase: "discovering",
      report: null,
      reportReview: null,
      plan: aged(finished),
      discovery: storedDiscovery("literature-check", "continue"),
    });
    model.requests.length = 0;

    const events = await answer({
      question: "Continue",
      researchState: port,
      research: { type: "continue", researchId: finished.researchId },
    });

    expect(port.commits.map((state) => state.phase)).toEqual([
      "discovering",
      "synthesizing",
      "reviewing",
      "reviewing",
      "completed",
    ]);
    expect(port.commits.some((state) => state.pending?.kind === "stale-plan")).toBe(false);
    const final = port.commits.at(-1)!;
    expect(final.discovery!.tests[0]!.status).toBe("proposed");
    expect(final.budget!.consumed.branchAttempts).toBe(finished.budget!.consumed.branchAttempts);
    expect(String(model.requests.at(-1)!.messages.at(-1)!.content)).toContain(
      `<contested outcome="not-assessed">\n<position>${CLAIM}`,
    );
    expect(
      events.some((event) => event.type === "status" && /hypotheses/i.test(event.message)),
    ).toBe(false);
  });

  it("answers a pending observation of a stored research with a long text and writes the report without a stale-plan question", async () => {
    const model = new PlanAndReportModel();
    const { finished, answer } = await gathered(model, new ResearchRegistry());
    const waiting = {
      ...finished,
      phase: "awaiting-observation" as const,
      report: null,
      reportReview: null,
      plan: aged(finished),
      pending: {
        decisionId: "decision-observation",
        kind: "observation" as const,
        artifactRevision: 1,
        subjectId: "t-1",
      },
      discovery: storedDiscovery("supplied-observation", "await-observation"),
    };
    const port = stored(waiting);
    model.requests.length = 0;

    await answer({ question: "t".repeat(4_001), researchState: port });

    expect(port.commits.slice(1, 3)).toMatchObject([
      { phase: "synthesizing", pending: null, revision: waiting.revision + 1 },
      { phase: "synthesizing", pending: null },
    ]);
    const final = port.commits.at(-1)!;
    expect(final.phase).toBe("completed");
    expect(port.commits.some((state) => state.pending?.kind === "stale-plan")).toBe(false);
    expect(final.discovery!.observations).toEqual([]);
    expect(
      model.requests.some((request) =>
        String(request.messages[0]?.content).startsWith("You classify"),
      ),
    ).toBe(false);
  });
});
