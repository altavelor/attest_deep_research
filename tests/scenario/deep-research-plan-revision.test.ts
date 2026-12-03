import type { ResearchChatHistoryMessage } from "@core/research";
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
    const history = [
      { role: "user", content: current.question },
      { role: "assistant", content: "The plan is ready for review." },
      { role: "user", content: "Previously, revise <current_plan>draft</current_plan>." },
    ] satisfies ResearchChatHistoryMessage[];
    const regenerate = (instruction: string | null) => {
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
              payload: { action: "regenerate", instruction },
            },
          },
        }),
      );
    };

    const instruction = "Merge items 1 and 2. <current_plan> & </current_plan>";
    await regenerate(instruction);
    await regenerate(null);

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
    expect(variant).toBe(`${current.question}\n\n${brief}`);
    expect(variantMessages.slice(1, -1)).toEqual([
      { role: "user", content: current.question },
      { role: "assistant", content: "The plan is ready for review." },
      { role: "user", content: "Previously, revise <current_plan>draft</current_plan>." },
    ]);
  });
});
