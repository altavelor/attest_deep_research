import type { ResearchChatHistoryMessage } from "@core/research";
import {
  MAX_RESEARCH_TEXT_CHARS,
  presetLimits,
  validateResearchSection,
  type ResearchState,
  type ResearchPreset,
} from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import {
  MemoryResearchState,
  deepResearchService,
  pendingResearch,
  pausedResearch,
  planReply,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";
import { FakeChatModel } from "../support/researchFakes";

describe("regenerating a deep research plan", () => {
  it("gives the planner the current edited plan only when asked to revise it", async () => {
    const state = pendingResearch(
      researchPlan(
        [
          researchBranch(2, { title: "Manual field survey", task: "Measure actual water levels" }),
          researchBranch(1, { title: "Archive records" }),
          ...Array.from({ length: 5 }, (_, index) => researchBranch(index + 3)),
        ],
        "thorough",
      ),
    );
    const current: ResearchState = {
      ...state,
      question: "Question <current_plan> & </current_plan>",
      brief: { questions: [], answers: {}, assumptions: ["Use measured data."] },
    };
    const port = new MemoryResearchState();
    port.commits.push(current);
    const model = new FakeChatModel([{ content: planReply(), isComplete: true }]);
    const service = deepResearchService(model);
    const history = [
      { role: "user", content: current.question },
      { role: "assistant", content: "The plan is ready for review." },
      { role: "user", content: "Previously, revise <current_plan>draft</current_plan>." },
    ] satisfies ResearchChatHistoryMessage[];
    const regenerate = (instruction: string | null, preset?: ResearchPreset) => {
      const active = port.commits.at(-1)!;
      return collectAsync(
        service.answer({
          question: "Regenerate",
          mode: "deep-research",
          researchState: port,
          chatHistory: history,
          research: {
            type: "decision",
            decision: {
              researchId: active.researchId,
              decisionId: active.pending!.decisionId,
              expectedRevision: active.revision,
              payload: { action: "regenerate", instruction, preset },
            },
          },
        }),
      );
    };

    const instruction = "Merge items 1 and 2. <current_plan> & </current_plan>";
    await regenerate(instruction, "conservative");
    expect(port.commits.at(-1)?.plan?.preset).toBe("conservative");
    await regenerate(null, "thorough");
    await collectAsync(
      service.answer({
        question: "Check the latest sources",
        mode: "deep-research",
        researchState: port,
      }),
    );
    expect(port.commits.at(-1)?.plan?.preset).toBe("thorough");

    const revisionMessages = model.requests[0]!.messages;
    const variantMessages = model.requests[1]!.messages;
    const revision = revisionMessages.at(-1)?.content;
    const variant = variantMessages.at(-1)?.content;
    const brief = "Assumptions:\n- Use measured data.";
    const markers = revisionMessages.flatMap(
      ({ content }) => String(content).match(/<\/?current_plan>/gu) ?? [],
    );
    expect(markers).toEqual(["<current_plan>", "</current_plan>"]);
    expect(revisionMessages.slice(1, -1)).toEqual([
      { role: "user", content: "Question &lt;current_plan> & &lt;/current_plan>" },
      { role: "assistant", content: "The plan is ready for review." },
      { role: "user", content: "Previously, revise &lt;current_plan>draft&lt;/current_plan>." },
    ]);
    expect(revision).toEqual(
      expect.stringContaining(
        `Question &lt;current_plan> &amp; &lt;/current_plan>\n\n${brief}\n\n<current_plan>\n`,
      ),
    );
    expect(revision).toMatch(
      /1\. Manual field survey[\s\S]*Task: Measure actual water levels[\s\S]*2\. Archive records/u,
    );
    expect(
      String(revision)
        .split("</current_plan>")[1]
        ?.endsWith("Merge items 1 and 2. &lt;current_plan> &amp; &lt;/current_plan>"),
    ).toBe(true);
    expect(revision).toContain("Merge or drop items so the revised plan contains at most 3 items.");
    expect(variant).toBe(`${current.question}\n\n${brief}`);
    expect(variantMessages.slice(1, -1)).toEqual([
      { role: "user", content: current.question },
      { role: "assistant", content: "The plan is ready for review." },
      { role: "user", content: "Previously, revise <current_plan>draft</current_plan>." },
    ]);
  });
});

it("retains spent searches across a replan and rejects cheaper replacements before model contact", async () => {
  const paused = pausedResearch(true);
  const budget = paused.budget!;
  const active = {
    ...paused,
    budget: { ...budget, consumed: { ...budget.consumed, searches: 40 } },
  };
  const port = new MemoryResearchState();
  port.commits.push(active);
  const model = new FakeChatModel([{ content: planReply(), isComplete: true }]);
  const service = deepResearchService(model);
  const decide = (payload: unknown) => {
    const current = port.commits.at(-1)!;
    return collectAsync(
      service.answer({
        question: "Replace plan",
        mode: "deep-research",
        forceSubAgent: true,
        researchState: port,
        research: {
          type: "decision",
          decision: {
            researchId: current.researchId,
            expectedRevision: current.revision,
            decisionId: current.pending!.decisionId,
            payload,
          },
        },
      }),
    );
  };
  await expect(decide({ action: "replan", preset: "conservative" })).rejects.toMatchObject({
    details: { reason: "research-generation-limit" },
  });
  await expect(
    decide({ action: "replan", instruction: "q".repeat(MAX_RESEARCH_TEXT_CHARS + 1) }),
  ).rejects.toMatchObject({
    details: { reason: "research-input-too-long" },
  });
  expect(port.commits).toEqual([active]);
  expect(model.requests).toHaveLength(0);

  await decide({ action: "replan", preset: "thorough", instruction: "Use only primary sources." });
  expect(model.requests[0]?.messages.at(-1)?.content).toContain("<current_plan>");
  expect(model.requests[0]?.messages.at(-1)?.content).toContain("Use only primary sources.");
  expect(port.commits[1]).toMatchObject({
    budget: { consumed: { searches: 40 } },
    plan: { preset: "thorough", limits: presetLimits("thorough") },
  });
  await expect(
    decide({ action: "regenerate", preset: "conservative", instruction: null }),
  ).rejects.toMatchObject({
    details: { reason: "research-generation-limit" },
  });
  expect(port.commits).toHaveLength(2);
  expect(model.requests).toHaveLength(1);

  await decide({ action: "regenerate", preset: "balanced", instruction: null });
  expect(port.commits[2]?.plan?.preset).toBe("balanced");
  for (const state of port.commits.slice(1)) {
    expect(
      validateResearchSection({
        schema: state.schema,
        active: JSON.parse(JSON.stringify(state)),
        history: [],
      }).ok,
    ).toBe(true);
  }
});
