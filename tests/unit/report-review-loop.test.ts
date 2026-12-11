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
import { FakeChatModel } from "../support/researchFakes";

const DRAFT = [
  "## Answer\n\nA <b> claim [source-1:revision-1].\n\n",
  "## Dates\n\nSeen [source-2:revision-1] and [source-3:revision-1].\n",
].join("");
const NOW = new Date("2026-05-16T00:00:00.000Z");

function reviewing(): ResearchState {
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
    reportReview: { draft: DRAFT, concise: false, cut: false, rounds: [], done: false },
  };
}

async function reviewed(replies: string[], finalizationRounds = 8, maxTokens?: number) {
  const model = new FakeChatModel(replies.map((content) => [{ content, isComplete: true }]));
  let state = reviewing();
  let left = finalizationRounds;
  let ids = 0;
  const calls: ReviewCallDiagnostic[] = [];
  await runReportReview({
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
    },
    mode: () => "strict",
    onStep: () => undefined,
    observe: (call) => calls.push(call),
    createId: (prefix) => `${prefix}-${++ids}`,
  });
  return { model, calls, review: state.reportReview! };
}

describe("report review loop", () => {
  it("shows the reviewer the question, the sections and their source counts, and no finding", async () => {
    const { model } = await reviewed([NO_REMARKS]);

    const [request] = model.requests;
    const [system, user] = request!.messages.map((message) => String(message.content));
    expect(system).toContain(currentDateLine(NOW));
    expect(user).toContain("<question>Question</question>\n<objective>Objective</objective>");
    expect(user).toContain('<section number="1">\n## Answer\n\nA &lt;b> claim');
    expect(user).toContain(
      '<signal section="1" cited="1" unopened=""/>\n<signal section="2" cited="2" unopened="source-2:revision-1"/>',
    );
    expect(user).not.toContain("UNSEEN FINDING TEXT");
    expect(request!.maxTokens).toBe(24_000);
    expect((await reviewed([NO_REMARKS], 8, 900)).model.requests[0]!.maxTokens).toBe(900);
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
