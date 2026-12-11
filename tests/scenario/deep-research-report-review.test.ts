import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import {
  ENGLISH_RESEARCH_LABELS,
  MAX_REPORT_DRAFT_CHARS,
  type ResearchReportReview,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { CONCISE_REPORT_INSTRUCTION } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { collectAsync } from "../support/async";
import {
  PlanAndReportModel,
  collectedResearch,
  deepResearchService,
  remarksReply,
  reportRemark,
  storedResearch,
  type MemoryResearchState,
} from "../support/deepResearch";

const CHART = JSON.stringify({
  title: "Readings",
  chartType: "line",
  series: [
    {
      name: "Readings",
      points: [
        { x: 2023, y: 12.5 },
        { x: 2024, y: 15 },
      ],
    },
  ],
});
const ANSWER = `## Answer\n\nThe moon causes tides.\n\n\`\`\`attest-chart\n${CHART}\n\`\`\`\n\n`;
const DRAFT = `${ANSWER}## Dates\n\nIt was seen in 2023 or 2024.\n`;

const rewrite = (text: string) => `<section number="2">\n## Dates\n\n${text}\n</section>`;

function model(): PlanAndReportModel {
  const scripted = new PlanAndReportModel();
  scripted.reportBody = DRAFT;
  return scripted;
}

async function turn(
  chat: PlanAndReportModel,
  port: MemoryResearchState,
  type: "continue" | "report" = "continue",
  request: Partial<ResearchRequest> = {},
) {
  const research: ResearchTurnInput = { type, researchId: "research-1" };
  const events = await collectAsync(
    deepResearchService(chat).answer({
      question: type,
      mode: "deep-research",
      researchState: port,
      research,
      ...request,
    }),
  );
  const last = events.at(-1);
  return { events, answer: last?.type === "complete" ? last.answer : null };
}

const final = (port: MemoryResearchState): ResearchState => port.commits.at(-1)!;

const reviews = (port: MemoryResearchState): ResearchReportReview[] =>
  port.commits.flatMap((state) => (state.phase === "reviewing" ? [state.reportReview!] : []));

const user = (request: { messages: readonly { content: unknown }[] }): string =>
  String(request.messages.at(-1)!.content);

const steps = (events: readonly ResearchStreamEvent[]) =>
  events.flatMap((event) =>
    event.type === "research-activity" && event.activity.stage === "review"
      ? [event.activity.step]
      : [],
  );

function reviewing(review: Partial<ResearchReportReview> = {}, finding?: string): ResearchState {
  return {
    ...collectedResearch("balanced", finding),
    phase: "reviewing",
    reportReview: { draft: DRAFT, concise: false, cut: false, rounds: [], done: false, ...review },
  };
}

describe("deep research report review", () => {
  it("publishes the section rewritten for a remark and keeps the others word for word", async () => {
    const chat = model();
    chat.reviewReplies = [remarksReply([2, "Two dates."])];
    chat.revisionReplies = [
      rewrite("It was seen in 2024.[source-9:revision-1][url:https://invented.example/page]"),
    ];
    const port = storedResearch(collectedResearch());

    const { events, answer } = await turn(chat, port, "continue", {
      includeContextDiagnostics: true,
    });

    expect(final(port).phase).toBe("completed");
    expect(answer!.answer).toContain("## Answer\n\nThe moon causes tides.");
    expect(answer!.answer).toContain("## Dates\n\nIt was seen in 2024.");
    expect(answer!.answer).not.toMatch(/source-9|invented\.example/);
    expect(answer!.answer).not.toContain("2023 or 2024");
    expect(answer!.artifacts).toMatchObject([{ type: "chart", title: "Readings" }]);
    expect(
      reviews(port).map((review) => [review.rounds.map((round) => round.revised), review.done]),
    ).toEqual([
      [[], false],
      [[false], false],
      [[true], false],
      [[true], true],
    ]);
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    expect(steps(events)).toEqual([
      { kind: "reviewing", round: 1, rounds: 2 },
      { kind: "revising", round: 1, rounds: 2, remarks: 1 },
      { kind: "reviewing", round: 2, rounds: 2 },
    ]);
    expect(answer!.contextDiagnostics?.deepResearch?.tokensByStage).toContainEqual(
      expect.objectContaining({ stage: "review", requests: 3 }),
    );
  });

  it("ends the review with the draft when the reviewer has no remark, cannot be read or fails", async () => {
    const replies = [
      remarksReply(),
      "Nothing to add.",
      () => {
        throw new Error("Model down");
      },
    ];
    for (const reply of replies) {
      const chat = model();
      chat.reviewReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect([chat.reviews.length, chat.revisions.length]).toEqual([1, 0]);
      expect(reviews(port).at(-1)).toMatchObject({ rounds: [], done: true });
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("stops after the two rounds of a balanced research although the reviewer still has remarks", async () => {
    const chat = model();
    chat.reviewReplies = [
      remarksReply([2, "Two dates."]),
      remarksReply([2, "No place."]),
      remarksReply([2, "Never asked."]),
    ];
    chat.revisionReplies = [rewrite("Seen in 2024."), rewrite("Seen in 2024 at sea.")];
    const port = storedResearch(collectedResearch());

    const { answer } = await turn(chat, port);

    expect([chat.reviews.length, chat.revisions.length]).toEqual([2, 2]);
    expect(user(chat.reviews[0]!)).not.toContain("<raised>");
    expect(user(chat.reviews[1]!)).toContain("<raised>Two dates.</raised>");
    expect(user(chat.reviews[1]!)).toContain("Seen in 2024.");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    expect(final(port).phase).toBe("completed");
    expect(answer!.answer).toContain("Seen in 2024 at sea.");
  });

  it("publishes the draft and reviews no further when a revision fails or comes back unusable", async () => {
    const replies = [
      () => {
        throw new Error("Model down");
      },
      { cut: rewrite("Seen in 2024.") },
      "I would rather not.",
    ];
    for (const reply of replies) {
      const chat = model();
      chat.reviewReplies = [remarksReply([2, "Two dates."])];
      chat.revisionReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect([chat.reviews.length, chat.revisions.length]).toEqual([1, 1]);
      expect(reviews(port).at(-1)).toMatchObject({
        draft: DRAFT,
        rounds: [{ revised: true }],
        done: true,
      });
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("continues a stored review with the revision of its last round, not with a new draft", async () => {
    const chat = model();
    chat.revisionReplies = [rewrite("Seen in 2024.")];
    const rounds = [
      { remarks: [reportRemark(1, 1, "Unclear.")], revised: true },
      { remarks: [reportRemark(2, 2, "Two dates.")], revised: false },
    ];
    const longerThanConciseShare = "Tides. ".repeat(3_000);
    const port = storedResearch(reviewing({ concise: true, rounds }, longerThanConciseShare));

    const { answer } = await turn(chat, port);

    expect([chat.requests.length, chat.reviews.length, chat.revisions.length]).toEqual([0, 0, 1]);
    expect(String(chat.revisions[0]!.messages[0]!.content)).toContain(CONCISE_REPORT_INSTRUCTION);
    expect(port.commits.map((state) => state.phase)).toEqual([
      "reviewing",
      "reviewing",
      "reviewing",
      "completed",
    ]);
    expect(answer!.answer).toContain("Seen in 2024.");
    expect(answer!.answer).toContain("Some collected material was shortened before the summary.");
  });

  it("publishes without a review when the report is asked for now, from the stored draft with no model call", async () => {
    const chat = model();
    const port = storedResearch(
      reviewing({ rounds: [{ remarks: [reportRemark(1, 2, "Two dates.")], revised: false }] }),
    );

    const { answer } = await turn(chat, port, "report");

    expect([chat.requests.length, chat.reviews.length, chat.revisions.length]).toEqual([0, 0, 0]);
    expect(reviews(port)).toMatchObject([{}, { done: true }]);
    expect(final(port).report!.stopReason).toBe(ENGLISH_RESEARCH_LABELS.stopUser);
    expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    expect(answer!.answer).toContain(`Stop reason: ${ENGLISH_RESEARCH_LABELS.stopUser}`);

    const gathering = storedResearch({ ...collectedResearch(), phase: "gathering" });
    await turn(chat, gathering, "report");

    expect([chat.requests.length, chat.reviews.length]).toEqual([1, 0]);
    expect(final(gathering).phase).toBe("completed");
  });

  it("reviews only a whole draft that can be stored, of a preset with review rounds", async () => {
    const filled = (length: number) => `${DRAFT}${"a".repeat(length - DRAFT.length)}`;
    const rows: [string, number, (chat: PlanAndReportModel) => ResearchState][] = [
      ["conservative", 0, () => collectedResearch("conservative")],
      [
        "cut",
        0,
        (chat) => {
          chat.cutReport = true;
          return collectedResearch();
        },
      ],
      [
        "too long",
        0,
        (chat) => {
          chat.reportBody = filled(MAX_REPORT_DRAFT_CHARS + 1);
          return collectedResearch();
        },
      ],
      [
        "at the bound",
        1,
        (chat) => {
          chat.reportBody = filled(MAX_REPORT_DRAFT_CHARS);
          return collectedResearch();
        },
      ],
    ];
    for (const [name, reviewed, arrange] of rows) {
      const chat = model();
      const port = storedResearch(arrange(chat));

      const { answer } = await turn(chat, port);

      expect([name, chat.reviews.length, reviews(port).length > 0]).toEqual([
        name,
        reviewed,
        reviewed > 0,
      ]);
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("keeps the last commit when stopped during the review or the revision and goes on from it", async () => {
    const chat = model();
    const port = storedResearch(collectedResearch());
    let stop = new AbortController();
    chat.reviewReplies = [
      () => {
        stop.abort();
        throw new DOMException("Stopped", "AbortError");
      },
      remarksReply([2, "Two dates."]),
    ];
    chat.revisionReplies = [
      () => {
        stop.abort();
        return rewrite("Written after the stop.");
      },
      rewrite("Seen in 2024."),
    ];

    await expect(turn(chat, port, "continue", { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(final(port)).toMatchObject({
      phase: "reviewing",
      reportReview: { rounds: [], done: false },
    });

    stop = new AbortController();
    await expect(turn(chat, port, "continue", { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(final(port).reportReview).toMatchObject({
      draft: DRAFT,
      rounds: [{ revised: false }],
      done: false,
    });

    const { answer } = await turn(chat, port);
    expect(chat.requests).toHaveLength(1);
    expect(answer!.answer).toContain("Seen in 2024.");
  });
});
