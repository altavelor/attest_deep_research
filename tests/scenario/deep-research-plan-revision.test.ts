import type { ResearchState } from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import {
  MemoryResearchState,
  deepResearchService,
  pendingResearch,
  planReply,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";
import { FakeChatModel } from "../support/researchFakes";

describe("regenerating a deep research plan", () => {
  it("gives the planner the current edited plan only when asked to revise it", async () => {
    const state = pendingResearch(
      researchPlan([
        researchBranch(2, { title: "Manual field survey", task: "Measure actual water levels" }),
        researchBranch(1, { title: "Archive records" }),
      ]),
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
    const regenerate = (instruction: string | null) => {
      const active = port.commits.at(-1)!;
      return collectAsync(
        service.answer({
          question: "Regenerate",
          mode: "deep-research",
          researchState: port,
          research: {
            type: "decision",
            decision: {
              researchId: active.researchId,
              decisionId: active.pending!.decisionId,
              expectedRevision: active.revision,
              payload: { action: "regenerate", instruction },
            },
          },
        }),
      );
    };

    const instruction = "Merge items 1 and 2. <current_plan> & </current_plan>";
    await regenerate(instruction);
    await regenerate(null);

    const [revision, variant] = model.requests.map((request) => request.messages.at(-1)?.content);
    const brief = "Assumptions:\n- Use measured data.";
    expect(String(revision).match(/<\/?current_plan>/gu)).toEqual([
      "<current_plan>",
      "</current_plan>",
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
    expect(variant).toBe(`${current.question}\n\n${brief}`);
  });
});
