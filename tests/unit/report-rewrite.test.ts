import type { ResearchStatePort } from "@application/ports/researchState";
import {
  MAX_REWRITE_EXCERPT_CHARS,
  MAX_REWRITE_REPORT_CHARS,
  ReportRewriteService,
  reportRewritePrompt,
  rewriteExcerpts,
} from "@application/use-cases/research/deep-research/ReportRewriteService";
import { ReportSynthesisService } from "@application/use-cases/research/deep-research";
import { finishedReportOf } from "@application/use-cases/chat/finishedReportOf";
import type { ChatResponseChunk } from "@core/agent";
import type { ChatDisplayMessage } from "@core/conversation";
import type { ResearchHistoryEntry, ResearchSectionView } from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import { deepResearchService, finishedReport, ResearchRegistry } from "../support/deepResearch";
import { fixedNow } from "../support/factories";
import { FakeChatModel } from "../support/researchFakes";

const REPORT = "Rates held at 17.5 [source-1:revision-1]. A guess [source-9:revision-9].";
const EXCERPT = {
  id: "source-1:revision-1",
  title: "Bank notes",
  text: "The rate was 17.5 percent.",
};
const BLOCK = JSON.stringify({
  type: "metrics",
  title: "Rate",
  items: [{ label: "Now", value: 17.5 }],
  citationIds: ["source-1:revision-1"],
});

function service(chunks: ChatResponseChunk[]) {
  const model = new FakeChatModel(chunks);
  const rewrite = new ReportRewriteService(
    new ReportSynthesisService({ chatModel: model, model: "m", chatOptions: {} }),
  );
  return { model, rewrite };
}

const input = (patch: object = {}) => ({
  question: "What is the rate?",
  report: REPORT,
  excerpts: [EXCERPT],
  instruction: null,
  now: fixedNow(),
  ...patch,
});

describe("report rewrite", () => {
  it("asks for the report again from itself and its excerpts, with the change requested", () => {
    const { system, user } = reportRewritePrompt(input({ instruction: "Add a chart <b>" }));

    expect(system).toContain("all the data you have");
    expect(user).toContain("<report>\nRates held at 17.5");
    expect(user).toContain('<excerpt source="[source-1:revision-1]" title="Bank notes">');
    expect(user).toContain("<request>Add a chart &lt;b></request>");
    expect(reportRewritePrompt(input()).user).toContain("Requested change: none");
  });

  it("carries the cited sources in the order of their first citation, each within its bound", () => {
    const long = {
      id: "b",
      source: { title: "B" },
      text: "x".repeat(MAX_REWRITE_EXCERPT_CHARS + 9),
    };
    const other = { id: "a", source: { title: "A" }, text: "a" };

    const excerpts = rewriteExcerpts("Cites [b] then [a] and [c].", [other, long]);

    expect(excerpts.map(({ id }) => id)).toEqual(["b", "a"]);
    expect(excerpts[0]!.text).toHaveLength(MAX_REWRITE_EXCERPT_CHARS);
  });

  it("draws a block written under a json label, checks its figures and drops unknown citations", async () => {
    const { rewrite } = service([
      {
        content: `Rates held [source-1:revision-1] [source-77:revision-1].\n\n\`\`\`json\n${BLOCK}\n\`\`\``,
        isComplete: true,
      },
    ]);

    const written = await rewrite.rewrite(input());

    expect(written.blocks).toMatchObject([{ items: [{ value: 17.5 }] }]);
    expect(written.markdown).toContain("[source-1:revision-1]");
    expect(written.markdown).not.toContain("source-77");
    expect(written.removedTokens).toBeGreaterThan(0);
  });

  it("refuses a report too long to carry whole instead of cutting its end", async () => {
    const { model, rewrite } = service([{ content: "Unused", isComplete: true }]);

    await expect(
      rewrite.rewrite(input({ report: "x".repeat(MAX_REWRITE_REPORT_CHARS + 1) })),
    ).rejects.toMatchObject({
      message: expect.stringContaining("too long"),
      details: { reason: "research-report-unavailable" },
    });
    expect(model.requests).toHaveLength(0);
  });

  it("refuses a rewrite stopped at the output limit so the earlier report stays", async () => {
    const { rewrite } = service([
      {
        content: "Half a report",
        isComplete: true,
        events: [{ type: "complete", stopReason: "length" }],
      },
    ]);

    await expect(rewrite.rewrite(input())).rejects.toMatchObject({
      details: { reason: "research-generation-failed" },
    });
  });
});

describe("the latest report of a chat", () => {
  const message = (patch: Partial<ChatDisplayMessage>): ChatDisplayMessage => ({
    role: "assistant",
    content: "Report text",
    createdAt: "2026-01-01T00:00:00.000Z",
    research: { researchId: "r1", artifact: "plan", revision: 4 },
    ...patch,
  });

  it("is the last message that refers to the research, with its revision", () => {
    const messages = [
      message({ content: "Old", research: { researchId: "r1", artifact: "plan", revision: 2 } }),
      message({ content: "New" }),
      message({ content: "Other", research: { researchId: "r2", artifact: "plan", revision: 9 } }),
    ];

    expect(finishedReportOf(messages, "r1")).toEqual({ markdown: "New", revision: 4 });
    expect(finishedReportOf(messages, "gone")).toBeNull();
    expect(finishedReportOf([message({ content: "  " })], "r1")).toBeNull();
  });

  it("names the sources a block cites so that a rewrite keeps them", () => {
    const block = {
      type: "metrics" as const,
      id: "report-chart-1",
      title: "Rate",
      items: [{ label: "Now", value: 17.5 }],
      citationIds: ["source-1:revision-1", "source-2:revision-1"],
    };

    const report = finishedReportOf(
      [message({ content: "Text", answer: { artifacts: [block] } as never })],
      "r1",
    );

    expect(report?.markdown).toContain("[source-1:revision-1] [source-2:revision-1]");
  });
});

describe("rewriting a finished report in a chat turn", () => {
  const entry: ResearchHistoryEntry = {
    researchId: "r1",
    question: "What is the rate?",
    phase: "completed",
    terminalReason: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    report: (({ markdown: _markdown, ...summary }) => summary)(finishedReport("x")),
  };
  const port = (view: ResearchSectionView): ResearchStatePort => ({
    read: () => view,
    commit: async () => {
      throw new Error("A rewrite changes no research state.");
    },
  });
  const finished: ResearchSectionView = { status: "ready", active: null, history: [entry] };

  async function run(view: ResearchSectionView, report: string | null, instruction: string | null) {
    const registry = new ResearchRegistry();
    const model = new FakeChatModel([
      { content: "Rates held [source-1:revision-1].", isComplete: true },
    ]);
    const events = deepResearchService(model).answer({
      question: "Regenerate the report",
      mode: "deep-research",
      researchState: port(view),
      research: { type: "rewrite", researchId: "r1", instruction },
      finalizeAnswer: registry.finalizeAnswer,
      resolveEvidence: registry.resolveEvidence,
      finishedReport: () => (report === null ? null : { markdown: report, revision: 4 }),
    });
    return { model, events: await collectAsync(events) };
  }

  it("answers with the new report, one revision past the old one, and searches nothing", async () => {
    const { model, events } = await run(finished, REPORT, "Shorter");

    expect(events).toContainEqual({
      type: "research",
      reference: { researchId: "r1", artifact: "plan", revision: 5 },
    });
    expect(events.at(-1)).toMatchObject({
      type: "complete",
      answer: { question: "What is the rate?" },
    });
    expect(model.requests).toHaveLength(1);
    expect(String(model.requests[0]!.messages.at(-1)!.content)).toContain(
      "<request>Shorter</request>",
    );
  });

  it.each([
    [
      "a research is in progress",
      { status: "ready", active: {}, history: [entry] },
      REPORT,
      "research-active",
    ],
    [
      "the research has no finished report",
      { status: "ready", active: null, history: [] },
      REPORT,
      "research-report-unavailable",
    ],
    ["the chat holds no report text", finished, null, "research-report-unavailable"],
  ] as const)("is refused when %s", async (_, view, report, reason) => {
    await expect(run(view as unknown as ResearchSectionView, report, null)).rejects.toMatchObject({
      details: { reason },
    });
  });
});
