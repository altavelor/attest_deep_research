import { describe, expect, it } from "vitest";

import { ReportReviewService } from "@application/use-cases/research/deep-research";
import type { ReportReviewInput } from "@application/use-cases/research/deep-research/ReportReviewService";
import type { ReportSynthesisInput } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import type { ReviewCallDiagnostic } from "@core/diagnostics";
import {
  MAX_REPORT_DRAFT_CHARS,
  sectionSignals,
  type ReportRemark,
} from "@core/research/deepResearch";
import type { ChatModelProvider, ChatRequest, ChatResponseChunk } from "@core/agent";
import { researchPlan } from "../support/deepResearch";

type Reply = string | { cut: string } | Error;

const SECTIONS = ["# Title\n\n", "## One\nAlpha.\n\n", "## Two\nBeta.\n"];
const NOW = new Date("2026-01-02T00:00:00.000Z");

const remark: ReportRemark = {
  remarkId: "remark-1",
  section: 2,
  quote: null,
  problem: "No source.",
  needs: "rewrite",
  title: "",
  task: "",
};

const synthesis: ReportSynthesisInput = {
  question: "Tides?",
  plan: researchPlan(),
  findings: [{ title: "Moon", text: "The moon pulls the oceans.", tokens: [] }],
  contested: [],
  verified: [],
  omissions: [],
  now: NOW,
};

const reviewInput: ReportReviewInput = {
  round: 2,
  question: "Tides?",
  objectives: ["Why"],
  sections: SECTIONS,
  signals: [],
  earlier: [],
  now: NOW,
};

const element = (number: number, body: string) =>
  `<section number="${number}">\n${body}\n</section>`;

class ScriptedModel implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];

  constructor(private readonly replies: Reply[]) {}

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    this.requests.push(request);
    const reply = this.replies.shift()!;
    if (reply instanceof Error) throw reply;
    const cut = typeof reply === "object";
    yield {
      content: cut ? reply.cut : reply,
      isComplete: true,
      events: cut ? [{ type: "complete", stopReason: "length" }] : [],
    };
  }

  promptChars(index: number): number {
    return this.requests[index]!.messages.reduce(
      (sum, message) => sum + String(message.content).length,
      0,
    );
  }
}

function observed(replies: Reply[]) {
  const model = new ScriptedModel(replies);
  const calls: ReviewCallDiagnostic[] = [];
  const service = new ReportReviewService({
    chatModel: model,
    model: "model",
    chatOptions: {},
    observe: (call) => calls.push(call),
  });
  return { model, calls, service };
}

describe("report review call outcomes", () => {
  it("reports each review call once with its outcome, the prompt length and the reply length", async () => {
    const replies: Reply[] = [
      '{"remarks": []}',
      '{"remarks": [{"section": 2, "problem": "No source."}]}',
      "not a verdict",
      { cut: '{"remarks": [{"section": 2, "prob' },
      new Error("network"),
    ];
    const { model, calls, service } = observed([...replies]);
    const lengths = replies.map((reply) =>
      typeof reply === "string" ? reply.length : reply instanceof Error ? 0 : reply.cut.length,
    );

    for (let index = 0; index < replies.length; index++) await service.review(reviewInput);

    expect(calls.map((call) => call.outcome)).toEqual([
      "no-remarks",
      "ok",
      "unreadable",
      "cut",
      "failed",
    ]);
    expect(calls.map((call) => call.outputChars)).toEqual(lengths);
    expect(calls.map((call) => call.inputChars)).toEqual(
      calls.map((_, index) => model.promptChars(index)),
    );
    expect(calls.every((call) => call.kind === "review" && call.round === 2)).toBe(true);
    expect(calls[0]).not.toHaveProperty("sections");
  });

  it("reports each revision call once and lists the sections of an accepted one", async () => {
    const room = MAX_REPORT_DRAFT_CHARS - SECTIONS.join("").length;
    const rows: [string, string[], Reply, ReviewCallDiagnostic["outcome"]][] = [
      ["accepted", SECTIONS, element(2, "## One\nBetter."), "ok"],
      ["cut reply", SECTIONS, { cut: element(2, "## One\nBetter") }, "cut"],
      ["no element", SECTIONS, "## One\nBetter.", "no-section"],
      ["moved heading", SECTIONS, element(2, "Better, without its heading."), "structure"],
      ["open fence", SECTIONS, element(2, "## One\n```\nopen"), "open-fence"],
      ["over the bound", SECTIONS, element(2, `## One\n${"a".repeat(room + 100)}`), "too-long"],
      ["empty report", ["A claim."], element(1, "```attest-chart\n{}\n```"), "empty-report"],
      ["failed call", SECTIONS, new Error("network"), "failed"],
    ];
    const { model, calls, service } = observed(rows.map(([, , reply]) => reply));

    for (const [, sections] of rows) {
      await service.revise(synthesis, sections, [{ ...remark, section: 1 }, remark], 3);
    }

    expect(calls.map((call) => call.outcome)).toEqual(rows.map(([, , , outcome]) => outcome));
    expect(calls[0]).toMatchObject({ kind: "revision", round: 3, sections: [2] });
    expect(calls.slice(1).some((call) => "sections" in call)).toBe(false);
    expect(calls[0]!.inputChars).toBe(model.promptChars(0));
    expect(calls[0]!.outputChars).toBe(element(2, "## One\nBetter.").length);
    expect(calls[7]!.outputChars).toBe(0);

    const failing = new ReportReviewService({
      chatModel: new ScriptedModel([element(2, "## One\nBetter."), '{"remarks": []}']),
      model: "model",
      chatOptions: {},
      observe: () => {
        throw new Error("observer");
      },
    });
    await expect(failing.revise(synthesis, SECTIONS, [remark], 1)).resolves.toContain("Better.");
    await expect(failing.review(reviewInput)).resolves.toEqual([]);
  });

  it("reconciles from the revised draft and the remarks, reads a reply that leaves a section out and reports it as a consistency call", async () => {
    const sections = ["## One\nAlpha 6 300.\n\n", "## Two\nBeta 6 300.\n\n", "## Three\nGamma.\n"];
    const asked = [
      { ...remark, section: 1, problem: "Old <price>." },
      { ...remark, section: 2 },
    ];
    const rows: [string, Reply, ReviewCallDiagnostic["outcome"], number[]][] = [
      ["one section left out", element(2, "## Two\nBeta 5 350."), "ok", [1, 2]],
      ["cut reply", { cut: element(2, "## Two\nBeta 5 350.") }, "cut", [1, 2]],
      ["moved heading", element(2, "Beta 5 350."), "structure", [1, 2]],
      ["every section left out", "Both are consistent.", "ok", [1, 2]],
      ["failed call", new Error("network"), "failed", [1, 2]],
      [
        "section that was not asked",
        element(1, "## One\nAlpha 5 350.") + element(2, "## Two\nBeta 5 350."),
        "ok",
        [2],
      ],
    ];
    const { model, calls, service } = observed(rows.map(([, reply]) => reply));

    const results = [];
    for (const [, , , numbers] of rows) {
      const remarks = asked.filter((remark) => numbers.includes(remark.section));
      results.push(await service.reconcile(synthesis, sections, remarks, 3));
    }

    const reconciled = "## One\nAlpha 6 300.\n\n## Two\nBeta 5 350.\n\n## Three\nGamma.\n";
    expect(results).toEqual([reconciled, null, null, null, null, reconciled]);
    expect(calls.map((call) => call.outcome)).toEqual(rows.map(([, , outcome]) => outcome));
    expect(calls[3]).toMatchObject({ sections: [] });
    expect(calls[5]).toMatchObject({ sections: [2] });
    expect(calls.every((call) => call.kind === "consistency" && call.round === 3)).toBe(true);
    expect(calls[0]).toMatchObject({ sections: [2] });
    expect(calls[0]!.inputChars).toBe(model.promptChars(0));
    const [system, user] = model.requests[0]!.messages.map((message) => String(message.content));
    expect(system).toContain("You write a research report");
    expect(system).toContain("still states a figure the revised sections no longer state");
    expect(system).not.toContain("Rewrite only the sections that have remarks");
    expect(user).toContain('<section number="1">\n## One\nAlpha 6 300.\n</section>');
    expect(user).toContain('<remark section="1">\n<problem>Old &lt;price>.</problem>');
  });

  it("sends each section the figures it shares with two or more others", async () => {
    const sections = ["## A\n12%.\n", "## B\n12%.\n", "## C\n12%.\n", "## D\nNone.\n"];
    const { model, service } = observed(["{}"]);

    await service.review({
      ...reviewInput,
      sections,
      signals: sectionSignals(sections, new Set()),
    });

    const user = String(model.requests[0]!.messages[1]!.content);
    expect(user).toContain('<signal section="3" cited="0" unopened="" repeated="12%"/>');
    expect(user).toContain('<signal section="4" cited="0" unopened=""/>');
  });

  it("does not report a call that is stopped, whether it throws or the stop arrives after the reply", async () => {
    const stop = new AbortController();
    const { calls, service } = observed(["{}", new DOMException("Stopped", "AbortError")]);
    stop.abort();

    await expect(service.review({ ...reviewInput, signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      service.revise({ ...synthesis, signal: stop.signal }, SECTIONS, [remark], 1),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(calls).toEqual([]);
  });
});
