import { ResearchReviewService } from "@application/use-cases/research/deep-research";
import type { ChatModelProvider } from "@core/agent";
import {
  initialExecutions,
  type BranchExecution,
  type ResearchState,
} from "@core/research/deepResearch";
import {
  REVIEW_QUOTE,
  ReviewModel,
  researchBranch,
  researchPlan,
  reviewReply,
  reviewStep,
  reviewableResearch,
} from "../support/deepResearch";
import { markdownSource, retrieved, webSource } from "../support/factories";

describe("research plan review request", () => {
  const claimed = (index: number, token: string, quote: string | null): BranchExecution => ({
    ...initialExecutions(researchPlan([researchBranch(index)]))[0]!,
    state: "completed",
    attempts: 1,
    finding: {
      text: "Found",
      citationTokens: [token],
      partial: false,
      ...(quote
        ? { claims: [{ text: "The moon matters", citationTokens: [token, "n1"], quote }] }
        : {}),
    },
  });
  const webQuote = "Tides <rise> & fall";
  const state = (indexQuote: string | null): ResearchState => ({
    ...reviewableResearch([researchBranch(1, { sourceScope: "webOnly" }), researchBranch(2)]),
    executions: [claimed(1, "w1", webQuote), claimed(2, "n1", indexQuote)],
  });
  const evidence = [
    retrieved("w1", webSource("https://tides.example.org/a?q=1"), "Web"),
    retrieved("n1", markdownSource("Notes/tides.md"), "Note"),
    retrieved("w2", webSource("https://tides.example.org/b"), "Web"),
  ];
  const review = (
    model: ChatModelProvider,
    spendRound = () => true,
    resolveEvidence = (tokens: readonly string[]) =>
      evidence.filter((chunk) => [...tokens, "w2"].includes(chunk.id)),
  ) =>
    new ResearchReviewService({
      chatModel: model,
      model: "model",
      chatOptions: {},
      resolveEvidence,
      spendRound,
    });

  it("shows claims escaped, names their sites and warns when a web step may carry notes", async () => {
    const escaped = "Tides &lt;rise> &amp; fall";
    const web = reviewStep("branch-1", escaped);
    const handed = reviewStep("branch-1", escaped, { handoffFrom: ["branch-2"] });
    const flags = async (indexQuote: string | null, ...add: object[]) => {
      const model = new ReviewModel([reviewReply(...add)]);
      const proposal = await review(model).propose(state(indexQuote));
      expect(String(model.reviews[0]!.messages[1]!.content)).toContain(`<quote>${escaped}</quote>`);
      return proposal.add.map((step) => [step.evidence.sites, step.mayCarryNotes]);
    };
    const sites = ["tides.example.org", "Notes/tides.md"];

    expect(await flags(null, web, handed)).toEqual([
      [sites, false],
      [sites, true],
    ]);
    expect(await flags(REVIEW_QUOTE, web, reviewStep("branch-2"))).toEqual([
      [sites, true],
      [["Notes/tides.md", "tides.example.org"], false],
    ]);
  });

  it("keeps the named sites within what a stored proposal can hold", async () => {
    const paths = ["p".repeat(4001), ...Array.from({ length: 8 }, (_, index) => `${index}.md`)];
    const many = () => [
      retrieved("file", webSource("file:///tides"), "No host"),
      ...paths.map((path) => retrieved(path, markdownSource(path), "Note")),
    ];
    const model = new ReviewModel([reviewReply(reviewStep("branch-2"))]);
    const proposal = await review(model, undefined, many).propose(state(REVIEW_QUOTE));
    const { sites } = proposal.add[0]!.evidence;

    expect(sites.map((site) => site.length)).toEqual([4000, 4, 4, 4, 4, 4, 4, 4]);
  });

  it("proposes nothing without a model round or after a failed reply", async () => {
    const silent = new ReviewModel([reviewReply(reviewStep("branch-2"))]);
    const empty = { add: [], cancel: [] };

    expect(await review(silent, () => false).propose(state(REVIEW_QUOTE))).toEqual(empty);
    expect(silent.reviews).toHaveLength(0);
    const broken = new ReviewModel([], () => {
      throw new Error("Server busy.");
    });
    expect(await review(broken).propose(state(REVIEW_QUOTE))).toEqual(empty);
  });
});
