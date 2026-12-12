import type { ResearchPhase } from "@core/research/deepResearch";
import { researchResumeEntry } from "@application/use-cases/research/deep-research/researchResume";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";

describe("deep research resume entry", () => {
  it("resumes a stored verification or hypothesis stage straight into the report and gathering at its stage", () => {
    const base = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const entry = (phase: ResearchPhase) => researchResumeEntry({ ...base, phase });

    expect([
      entry("verifying"),
      entry("synthesizing"),
      entry("discovering"),
      entry("awaiting-observation"),
      entry("gathering"),
    ]).toEqual([
      { phase: "synthesizing", synthesizing: true },
      { phase: "synthesizing", synthesizing: true },
      { phase: "synthesizing", synthesizing: true },
      { phase: "synthesizing", synthesizing: true },
      { phase: "gathering", synthesizing: false },
    ]);
  });
});
