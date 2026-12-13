import { ResearchPlanService } from "@application/use-cases/research/deep-research";
import { currentDateLine } from "@core/research";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { planFlow } from "@apps/obsidian/ui/chat/deep-research/researchPlanFlow";
import {
  ENGLISH_RESEARCH_LABELS,
  possibleCheckpoints,
  testsHypotheses,
} from "@core/research/deepResearch";
import {
  pendingResearch,
  planReply,
  researchBranch,
  researchPlan,
  reviewableResearch,
} from "../support/deepResearch";
import { FakeChatModel } from "../support/researchFakes";

const chain = [
  researchBranch(1),
  researchBranch(2, { dependsOn: ["branch-1"] }),
  researchBranch(3, { dependsOn: ["branch-2"] }),
  researchBranch(4, { dependsOn: ["branch-3"] }),
];

const emptyDiscovery = {
  hypotheses: [],
  tests: [],
  observations: [],
  cycles: [],
  notes: [],
  executions: [],
  omissions: [],
};

describe("research plan generation", () => {
  it("includes the injected current date when generating and revising the plan", async () => {
    const initialDate = new Date("2026-12-04T12:00:00Z");
    const revisedDate = new Date("2027-01-02T12:00:00Z");
    let now = initialDate;
    const chatModel = new FakeChatModel([{ content: planReply(), isComplete: true }]);
    const service = new ResearchPlanService({
      chatModel,
      model: "model",
      chatOptions: {},
      labels: ENGLISH_RESEARCH_LABELS,
      chatScope: "indexOnly",
      preset: "balanced",
      generationsUsed: 1,
      createId: () => "plan-1",
      now: () => now,
    });

    const plan = await service.generate("Question?", null);
    now = revisedDate;
    await service.generate("Question?", "Focus on costs", plan);

    expect(chatModel.requests.map((request) => request.messages[0])).toEqual(
      [initialDate, revisedDate].map((date) => ({
        role: "system",
        content: expect.stringContaining(currentDateLine(date)),
      })),
    );
  });

  it("reports the initial plan request once before the model call and leaves revisions out", async () => {
    const date = new Date("2026-12-04T12:00:00Z");
    const chatModel = new FakeChatModel([{ content: planReply(), isComplete: true }]);
    const prompts: { prompt: RunPromptSnapshot; requestsSoFar: number }[] = [];
    const service = new ResearchPlanService({
      chatModel,
      model: "model",
      chatOptions: {},
      chatHistory: [
        { role: "user", content: "Earlier" },
        { role: "assistant", content: "Reply" },
      ],
      labels: ENGLISH_RESEARCH_LABELS,
      chatScope: "indexOnly",
      preset: "balanced",
      generationsUsed: 1,
      brief: { questions: [], answers: {}, assumptions: ["Plain reading"] },
      createId: () => "plan-1",
      now: () => date,
      onPrompt: (prompt) => prompts.push({ prompt, requestsSoFar: chatModel.requests.length }),
    });

    const plan = await service.generate("Question?", null);
    await service.generate("Question?", "Focus on costs", plan);

    expect(prompts).toHaveLength(1);
    const { prompt, requestsSoFar } = prompts[0]!;
    expect(requestsSoFar).toBe(0);
    expect(prompt.system?.text).toContain(currentDateLine(date));
    expect(prompt.system?.sections?.map((mark) => mark.id)).toEqual(["instructions", "date"]);
    const sentSystem = chatModel.requests[0]!.messages[0]!.content;
    expect(prompt.system?.text).toBe(sentSystem);
    expect(sentSystem.endsWith(`\n${currentDateLine(date)}`)).toBe(true);
    expect(chatModel.requests[0]!.messages.at(-1)!.content).toBe(prompt.input[0]!.text);
    expect(prompt.system?.sections?.[1]?.start).toBe(sentSystem.indexOf(currentDateLine(date)));
    expect(prompt.input[0]?.sections).toEqual([
      { id: "question", start: 0 },
      { id: "assumptions", start: "Question?\n\n".length },
    ]);
    expect(prompt.history).toEqual({ messages: 2, chars: "Earlier".length + "Reply".length });
    expect(prompt.input).toHaveLength(1);
    expect(prompt.input[0]).toMatchObject({
      role: "user",
      text: "Question?\n\nAssumptions:\n- Plain reading",
    });

    const unbriefed: RunPromptSnapshot[] = [];
    await new ResearchPlanService({
      chatModel: new FakeChatModel([{ content: planReply(), isComplete: true }]),
      model: "model",
      chatOptions: {},
      labels: ENGLISH_RESEARCH_LABELS,
      chatScope: "indexOnly",
      preset: "balanced",
      generationsUsed: 1,
      createId: () => "plan-2",
      now: () => date,
      onPrompt: (snapshot) => unbriefed.push(snapshot),
    }).generate("Question?", null);
    expect(unbriefed[0]?.input[0]?.sections).toEqual([{ id: "question", start: 0 }]);
  });
});

describe("possible plan review checkpoints", () => {
  it("shows the preset's first checkpoints only when changes can be proposed", () => {
    const state = pendingResearch(researchPlan(chain, "balanced"));
    expect(possibleCheckpoints(state.plan!, "propose", state)).toEqual([0, 1]);
    expect(possibleCheckpoints(state.plan!, "strict", state)).toEqual([]);
  });

  it("leaves disabled-only levels out of the review allowance", () => {
    const plan = researchPlan(
      [...chain.slice(0, 2), { ...chain[2]!, priority: "optional", enabled: false }],
      "thorough",
    );
    expect(possibleCheckpoints(plan, "propose", pendingResearch(plan))).toEqual([0, 1]);
  });

  it("skips reviewed levels and caps the remaining checkpoints by rounds already used", () => {
    const state = reviewableResearch(chain);
    const review = { ...state.review!, reviewedLevel: 0, rounds: 1 };
    expect(possibleCheckpoints(state.plan!, "propose", { ...state, review })).toEqual([1]);
    expect(
      possibleCheckpoints(state.plan!, "propose", { ...state, review: { ...review, rounds: 2 } }),
    ).toEqual([]);
  });

  it("starts at the highest level with an attempt, even if switching modes there", () => {
    const state = reviewableResearch(chain);
    const executions = state.executions.map((execution, index) => ({
      ...execution,
      attempts: index < 3 ? 1 : 0,
    }));
    expect(possibleCheckpoints(state.plan!, "propose", { ...state, executions })).toEqual([2, 3]);
  });

  it("hides checkpoints after gathering, during discovery, and in older research without review state", () => {
    const state = reviewableResearch(chain);
    for (const update of [
      { discovery: emptyDiscovery },
      { phase: "discovering" as const },
      { phase: "verifying" as const },
      { phase: "synthesizing" as const },
      { review: null },
    ]) {
      expect(possibleCheckpoints(state.plan!, "propose", { ...state, ...update })).toEqual([]);
    }
  });
});

describe("final stages", () => {
  it("shows the hypothesis stage only for a research that holds hypotheses and the report review only for a preset with rounds", () => {
    const plan = researchPlan(undefined, "conservative");
    const state = pendingResearch(plan);
    const hypothesis = {
      hypothesisId: "h-1",
      revision: 1,
      previousRevision: null,
      branchId: "branch-1",
      claim: "Moon drives tides",
      alternative: "Wind",
      prediction: "Lunar cycle",
      disconfirmation: "No cycle",
      status: "untested" as const,
      observationIds: [],
    };
    expect(testsHypotheses(null)).toBe(false);
    expect(testsHypotheses({ ...state, discovery: emptyDiscovery })).toBe(false);
    expect(
      testsHypotheses({
        ...state,
        discovery: { ...emptyDiscovery, hypotheses: [hypothesis] },
      }),
    ).toBe(true);
    expect(
      [plan, researchPlan(undefined, "balanced")].map(
        (entry) => planFlow(entry, "propose", null).reviewRounds,
      ),
    ).toEqual([null, 2]);
  });
});
