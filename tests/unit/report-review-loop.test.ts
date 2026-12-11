import { describe, expect, it, vi } from "vitest";

import {
  ReportReviewService,
  ReportSynthesisService,
} from "@application/use-cases/research/deep-research";
import { runReportReview } from "@application/use-cases/research/deep-research/researchReportReview";
import { runResearch } from "@application/use-cases/research/deep-research/researchRun";
import type { TurnScope } from "@application/use-cases/research/deep-research/researchTurnScope";
import type { ReviewCallDiagnostic } from "@core/diagnostics";
import { currentDateLine } from "@core/research";
import {
  ENGLISH_RESEARCH_LABELS,
  type ResearchBudgetOwner,
  type ResearchState,
} from "@core/research/deepResearch";
import {
  MemoryResearchState,
  NO_REMARKS,
  collectedResearch,
  remarksReply,
} from "../support/deepResearch";
import type { ChatRequest, ChatResponseChunk } from "@core/agent";
import { FakeChatModel } from "../support/researchFakes";

const DRAFT = [
  "## Answer\n\nA <b> claim [source-1:revision-1].\n\n",
  "## Dates\n\nSeen [source-2:revision-1] and [source-3:revision-1].\n",
].join("");
const NOW = new Date("2026-05-16T00:00:00.000Z");

function reviewing(draft = DRAFT): ResearchState {
  const state = collectedResearch("balanced", "UNSEEN FINDING TEXT");
  const [done] = state.executions;
  const unread = (token: string) => ({ ...done!.finding!, unreadCitedTokens: [token] });
  return {
    ...state,
    phase: "reviewing",
    executions: [
      { ...done!, finding: unread("source-2:revision-1") },
      { ...done!, workId: "other", state: "failed", finding: unread("source-3:revision-1") },
    ],
    reportReview: { draft, concise: false, cut: false, rounds: [], done: false },
  };
}

class StoppingModel extends FakeChatModel {
  constructor(
    chunks: ConstructorParameters<typeof FakeChatModel>[0],
    private readonly stop: AbortController,
    private readonly stopAt: number,
  ) {
    super(chunks);
  }

  override async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    if (this.requests.length + 1 === this.stopAt) {
      this.stop.abort();
      throw new DOMException("Stopped", "AbortError");
    }
    yield* super.streamChat(request);
  }
}

async function reviewed(
  replies: string[],
  finalizationRounds = 8,
  maxTokens?: number,
  draft = DRAFT,
  stopAt = 0,
) {
  const stop = new AbortController();
  const chunks = replies.map((content) => [{ content, isComplete: true }]);
  const model = stopAt > 0 ? new StoppingModel(chunks, stop, stopAt) : new FakeChatModel(chunks);
  let state = reviewing(draft);
  let left = finalizationRounds;
  let ids = 0;
  const calls: ReviewCallDiagnostic[] = [];
  const run = runReportReview({
    state: () => state,
    commit: async (patch) => (state = { ...state, ...patch }),
    owner: { spendFinalization: () => left-- > 0 } as unknown as ResearchBudgetOwner,
    scope: {} as TurnScope,
    service: new ReportReviewService({
      chatModel: model,
      model: "model",
      chatOptions: maxTokens === undefined ? {} : { maxTokens },
      observe: (call) => calls.push(call),
    }),
    request: {
      question: state.question,
      plan: state.plan!,
      findings: [],
      contested: [],
      verified: [],
      omissions: [],
      now: NOW,
      signal: stop.signal,
    },
    mode: () => "strict",
    onStep: () => undefined,
    observe: (call) => calls.push(call),
    createId: (prefix) => `${prefix}-${++ids}`,
  });
  const stopped =
    stopAt > 0
      ? await run.then(
          () => null,
          (error: unknown) => error,
        )
      : await run;
  return { model, calls, review: state.reportReview!, stopped };
}

describe("report review loop", () => {
  it("shows the reviewer the question, the sections and their source counts, and no finding", async () => {
    const { model } = await reviewed([NO_REMARKS]);

    const [request] = model.requests;
    const [system, user] = request!.messages.map((message) => String(message.content));
    expect(system).toContain(currentDateLine(NOW));
    expect(system).toContain("that several sections state is one defect per section");
    expect(user).toContain("<question>Question</question>\n<objective>Objective</objective>");
    expect(user).toContain('<section number="1">\n## Answer\n\nA &lt;b> claim');
    expect(user).toContain(
      '<signal section="1" cited="1" unopened=""/>\n<signal section="2" cited="2" unopened="source-2:revision-1"/>',
    );
    expect(user).not.toContain("UNSEEN FINDING TEXT");
    expect(request!.maxTokens).toBe(24_000);
    expect((await reviewed([NO_REMARKS], 8, 900)).model.requests[0]!.maxTokens).toBe(900);
  });

  it("counts a review whose reply it could read, empty or not, once per round, and no other call", async () => {
    const remark = JSON.stringify({
      remarks: [{ section: 1, problem: "Unsupported.", quote: "A &lt;b> claim" }],
    });
    const rewrite = (text: string) => `<section number="1">\n## Answer\n\n${text}\n</section>`;
    const asked = async (...args: Parameters<typeof reviewed>) =>
      (await reviewed(...args)).review.asked;

    expect(await asked([NO_REMARKS])).toBe(1);
    expect(await asked(["not a reply"])).toBeUndefined();
    expect(await asked([remark], 0)).toBeUndefined();
    expect(await asked([remark, rewrite("Once."), remark, rewrite("Twice.")])).toBe(2);
  });

  it("ends with the draft it has when no finalization round is left for a review or its revision", async () => {
    const remark = JSON.stringify({
      remarks: [{ section: 1, problem: "Unsupported.", quote: "A &lt;b> claim" }],
    });

    const unreviewed = await reviewed([remarksReply([1, "Unsupported."])], 0);
    const unrevised = await reviewed([remark], 1);
    const rewrite = (text: string) => `<section number="1">\n## Answer\n\n${text}\n</section>`;
    const twoRounds = await reviewed([
      remark,
      rewrite("Fixed once."),
      remark,
      rewrite("Fixed twice."),
    ]);

    expect(unreviewed.model.requests).toHaveLength(0);
    expect(unreviewed.calls).toEqual([
      { kind: "review", round: 1, outcome: "no-round", inputChars: 0, outputChars: 0 },
    ]);
    expect(unrevised.calls.map(({ kind, round, outcome }) => [kind, round, outcome])).toEqual([
      ["review", 1, "ok"],
      ["revision", 1, "no-round"],
    ]);
    expect(twoRounds.calls.map(({ kind, round, outcome }) => [kind, round, outcome])).toEqual([
      ["review", 1, "ok"],
      ["revision", 1, "ok"],
      ["review", 2, "ok"],
      ["revision", 2, "ok"],
    ]);
    expect(unreviewed.review).toMatchObject({ draft: DRAFT, rounds: [], done: true });
    expect(unrevised.model.requests).toHaveLength(1);
    expect(unrevised.review).toMatchObject({
      draft: DRAFT,
      rounds: [{ remarks: [{ remarkId: "remark-1", quote: "A <b> claim" }], revised: true }],
      done: true,
    });
  });

  it("rewrites the sections that repeat a replaced figure in the round of the revision, when a round is left for it", async () => {
    const prices = "## Prices\n\n| Item | Price |\n| --- | --- |\n| Block | 6 300 |\n\n";
    const conclusion = "## Conclusion\n\nA block costs 6 300.\n";
    const section = (number: number, body: string) =>
      `<section number="${number}">\n${body}\n</section>`;
    const replies = [
      remarksReply([1, "Wrong price."]),
      section(1, prices.replace("6 300", "5 350")),
      section(2, "## Conclusion\n\nA block costs 5 350."),
    ];
    const outcomes = (calls: ReviewCallDiagnostic[]) =>
      calls.map(({ kind, round, outcome }) => [kind, round, outcome]);

    const spent = await reviewed(replies, 3, undefined, prices + conclusion);
    const unspent = await reviewed(replies.slice(0, 2), 2, undefined, prices + conclusion);
    const stopped = await reviewed(replies, 8, undefined, prices + conclusion, 3);

    expect(outcomes(spent.calls)).toEqual([
      ["review", 1, "ok"],
      ["revision", 1, "ok"],
      ["consistency", 1, "ok"],
      ["review", 2, "no-round"],
    ]);
    expect(spent.review.draft).toBe(
      `${prices.replace("6 300", "5 350")}## Conclusion\n\nA block costs 5 350.\n`,
    );
    expect(spent.review.rounds).toMatchObject([{ revised: true }]);
    expect(outcomes(unspent.calls)).toEqual([
      ["review", 1, "ok"],
      ["revision", 1, "ok"],
      ["consistency", 1, "no-round"],
      ["review", 2, "no-round"],
    ]);
    expect(unspent.calls[2]).toMatchObject({ inputChars: 0, outputChars: 0 });
    expect(unspent.model.requests).toHaveLength(2);
    expect(unspent.review.draft).toBe(`${prices.replace("6 300", "5 350")}${conclusion}`);
    const notes = "## Notes\n\nA remark.\n";
    const later = await reviewed(
      [
        remarksReply([3, "Unclear."]),
        section(3, "## Notes\n\nA clear remark."),
        remarksReply([1, "Wrong price."]),
        replies[1]!,
        replies[2]!,
      ],
      8,
      undefined,
      prices + conclusion + notes,
    );
    expect(outcomes(later.calls)).toEqual([
      ["review", 1, "ok"],
      ["revision", 1, "ok"],
      ["review", 2, "ok"],
      ["revision", 2, "ok"],
      ["consistency", 2, "ok"],
    ]);
    expect(later.review.draft).toContain("A block costs 5 350.");
    expect(stopped.stopped).toMatchObject({ name: "AbortError" });
    expect(stopped.review).toMatchObject({ draft: prices + conclusion, done: false });
    expect(stopped.review.rounds).toMatchObject([{ revised: false }]);
    expect(stopped.calls.map(({ kind }) => kind)).toEqual(["review", "revision"]);
  });

  it("hands the observer of a run to the review loop, which reports the round it cannot spend", async () => {
    const state = reviewing();
    const exhausted = {
      ...state,
      budget: { ...state.budget!, consumed: { ...state.budget!.consumed, modelRounds: 1_000_000 } },
    };
    const unused = { path: "main" as const, run: () => Promise.reject(new Error("unused")) };
    const chatModel = new FakeChatModel([]);
    const calls: ReviewCallDiagnostic[] = [];

    await runResearch(exhausted, {
      port: new MemoryResearchState(),
      runner: unused,
      synthesis: new ReportSynthesisService({ chatModel, model: "model", chatOptions: {} }),
      createReportReview: () =>
        new ReportReviewService({ chatModel, model: "model", chatOptions: {} }),
      observeReview: (call) => {
        calls.push(call);
        throw new Error("observer");
      },
      labels: ENGLISH_RESEARCH_LABELS,
      now: () => NOW,
      setTimer: () => () => undefined,
      createId: (prefix) => `${prefix}-1`,
      onState: () => undefined,
      onStatus: () => undefined,
    });

    expect(chatModel.requests).toHaveLength(0);
    expect(calls).toEqual([
      { kind: "review", round: 1, outcome: "no-round", inputChars: 0, outputChars: 0 },
    ]);
  });

  it("releases the sub-agent budget and the stop listener once when a turn is stopped in review", async () => {
    const stop = new AbortController();
    const listen = vi.spyOn(stop.signal, "addEventListener");
    const unlisten = vi.spyOn(stop.signal, "removeEventListener");
    const detach = vi.fn();
    const unused = { path: "main" as const, run: () => Promise.reject(new Error("unused")) };
    const run = runResearch(reviewing(), {
      port: new MemoryResearchState(),
      runner: unused,
      subAgents: { attach: () => detach, createRunner: () => unused },
      synthesis: {} as ReportSynthesisService,
      createReportReview: () =>
        new ReportReviewService({
          chatModel: {
            listModels: async () => [],
            async *streamChat(): AsyncIterable<never> {
              stop.abort();
              throw new DOMException("Stopped", "AbortError");
            },
          },
          model: "model",
          chatOptions: {},
        }),
      labels: ENGLISH_RESEARCH_LABELS,
      signal: stop.signal,
      now: () => NOW,
      setTimer: () => () => undefined,
      createId: (prefix) => `${prefix}-1`,
      onState: () => undefined,
      onStatus: () => undefined,
    });

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(detach).toHaveBeenCalledTimes(1);
    expect(unlisten.mock.calls).toEqual([["abort", listen.mock.calls[0]![1]]]);
  });
});
