import {
  currentStageNumber,
  emptyBudgetState,
  researchStages,
  writingSections,
  writingStep,
  type ResearchActivity,
  type ResearchDiscovery,
  type ResearchPhase,
} from "@core/research/deepResearch";
import { ResearchActivityReporter } from "@application/use-cases/research/deep-research/researchActivityReporter";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";

describe("deep research activity", () => {
  it("reads the written headings of a streamed report and lists the outline left to write", () => {
    const step = writingStep("# Summary\nTides follow the moon.\n\n## 2. Risks ##\nSome");
    expect(step).toEqual({ kind: "writing", words: 11, headings: ["Summary", "2. Risks"] });
    expect(writingSections(["Summary", "Risks", "Advice"], step.headings)).toEqual([
      { title: "Summary", status: "done" },
      { title: "2. Risks", status: "current" },
      { title: "Advice", status: "pending" },
    ]);
  });

  it("derives the stages after the gather wave from the phase, with hypotheses only when stored and a review only for a preset with rounds", () => {
    const plan = researchPlan([researchBranch(1)], "balanced");
    const base = gatheringResearch(plan);
    const hypothesis = {
      hypothesisId: "h-1",
      revision: 1,
      previousRevision: null,
      branchId: "branch-1",
      claim: "The moon drives tides.",
      alternative: "Wind drives tides.",
      prediction: "Tides follow the lunar cycle.",
      disconfirmation: "Tides ignore the lunar cycle.",
      status: "untested" as const,
      observationIds: [],
    };
    const stored = {
      hypotheses: [hypothesis],
      tests: [],
      observations: [],
      cycles: [],
      notes: [],
      executions: [],
      omissions: [],
    };
    const at = (phase: ResearchPhase, discovery: ResearchDiscovery | null = null): string => {
      const rows = researchStages({ ...base, phase, discovery });
      return `${currentStageNumber(rows)}/${rows.map((row) => `${row.stage}:${row.status}`).join(" ")}`;
    };
    expect([
      at("synthesizing"),
      at("discovering", stored),
      at("verifying", stored),
      at("synthesizing", stored),
      at("reviewing", stored),
      at("completed", stored),
    ]).toEqual([
      "1/writing:running review:pending",
      "1/hypotheses:running writing:pending review:pending",
      "2/hypotheses:done writing:pending review:pending",
      "2/hypotheses:done writing:running review:pending",
      "3/hypotheses:done writing:done review:running",
      "3/hypotheses:done writing:done review:done",
    ]);
    expect(
      researchStages({
        ...gatheringResearch(researchPlan([researchBranch(1)], "conservative")),
        phase: "synthesizing",
      }).map((row) => row.stage),
    ).toEqual(["writing"]);
  });

  it("times each stage of a turn and ends the open stage when writing starts", () => {
    let now = 0;
    const emitted: ResearchActivity[] = [];
    const reporter = new ResearchActivityReporter(
      "research-1",
      () => now,
      () => emptyBudgetState(),
      (activity) => emitted.push(activity),
    );
    reporter.step("hypotheses", writingStep(""));
    now = 10;
    reporter.writing("Summary");
    expect(emitted.map((activity) => activity.stages)).toEqual([
      { hypotheses: { startedAt: 0 } },
      { hypotheses: { startedAt: 0, endedAt: 10 }, writing: { startedAt: 10 } },
    ]);
  });

  it("reports writing in steps of words and of reasoning", () => {
    const emitted: ResearchActivity[] = [];
    const reporter = new ResearchActivityReporter(
      "research-1",
      () => 0,
      () => emptyBudgetState(),
      (activity) => emitted.push(activity),
    );
    const words = (count: number): string => Array.from({ length: count }, () => "w").join(" ");
    reporter.writing(words(1));
    reporter.writing(words(25));
    reporter.writing(words(26));
    reporter.writing(`${words(26)}\n## Risks`);
    reporter.writing(`${words(26)}\n## Risks`, 24);
    reporter.writing(`${words(26)}\n## Risks`, 25);
    reporter.writing("## Risks", 25);
    reporter.writing("## Risks", 50);
    reporter.writing("## Risks", 2);
    reporter.writing("## Risks", 4);
    expect(emitted.map((activity) => activity.step)).toEqual([
      { kind: "writing", words: 1, headings: [] },
      { kind: "writing", words: 26, headings: [] },
      { kind: "writing", words: 28, headings: ["Risks"] },
      { kind: "writing", words: 28, headings: ["Risks"], thinking: 25 },
      { kind: "writing", words: 2, headings: ["Risks"], thinking: 25 },
      { kind: "writing", words: 2, headings: ["Risks"], thinking: 50 },
      { kind: "writing", words: 2, headings: ["Risks"], thinking: 2 },
    ]);
  });
});
