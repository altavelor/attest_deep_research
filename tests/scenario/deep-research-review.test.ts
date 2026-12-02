import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import { initialPlanReview, type ResearchState } from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import {
  BranchModelRounds,
  CitingReportModel,
  MemoryResearchState,
  deepResearchService,
  gatheringResearch,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";
import { markdownSource, retrieved } from "../support/factories";
import { FakeRetriever } from "../support/researchFakes";

const LEVELS = [researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })];

function approved(): ResearchState {
  return {
    ...gatheringResearch(researchPlan(LEVELS, "balanced")),
    review: initialPlanReview(),
  };
}

async function continued(state: ResearchState, request: Partial<ResearchRequest> = {}) {
  const port = new MemoryResearchState();
  port.commits.push(state);
  const model = new CitingReportModel();
  const events = await collectAsync(
    deepResearchService(model, {
      retriever: new FakeRetriever({
        chunks: [
          retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), "The moon causes tides."),
        ],
        citations: [],
        usedFallback: false,
      }),
      modelRound: new BranchModelRounds(),
      now: () => new Date("2026-01-01T01:00:00.000Z"),
    }).answer({
      question: "Continue",
      mode: "deep-research",
      researchState: port,
      research: { type: "continue", researchId: state.researchId },
      ...request,
    }),
  );
  return { port, model, events };
}

const eventTrace = (events: readonly ResearchStreamEvent[]) =>
  events.flatMap((event) => {
    if (event.type === "status") return [event.message];
    if (event.type === "research") return [`research ${event.reference.revision}`];
    return event.type === "delta" || event.type === "complete" ? [event.type] : [];
  });

const commitTrace = (commits: readonly ResearchState[]) =>
  commits.slice(1).map((state) => {
    const open = state.budget?.openAllocations.map((entry) => entry.searches) ?? [];
    const executions = state.executions.map((entry) => entry.state).join(" ");
    return `${state.phase}: ${executions} [${open.join(" ")}]`;
  });

describe("deep research plan review", () => {
  it("gathers a strict research in the order of a research without reviews", async () => {
    const run = await continued(approved());

    expect(commitTrace(run.port.commits)).toEqual([
      "gathering: pending pending []",
      "gathering: running pending [30]",
      "gathering: completed pending []",
      "gathering: completed running [30]",
      "gathering: completed completed []",
      "discovering: completed completed []",
      "discovering: completed completed []",
      "synthesizing: completed completed []",
      "completed: completed completed []",
    ]);
    expect(eventTrace(run.events)).toEqual([
      "research 3",
      "research 4",
      "Researching: Branch 1",
      "research 5",
      "research 6",
      "Researching: Branch 2",
      "research 7",
      "Testing hypotheses…",
      "research 8",
      "research 9",
      "research 10",
      "Writing the research report…",
      "research 11",
      "research 11",
      "delta",
      "complete",
    ]);
    expect(run.model.requests.map((request) => String(request.messages[0]!.content))).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^You review the plan/u)]),
    );
  });
});
