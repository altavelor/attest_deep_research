import {
  PlanAndReportModel,
  collectedResearch,
  remarksReply,
  storedResearch,
} from "../support/deepResearch";
import {
  CHECK,
  agents,
  anchored,
  researchReply,
  reviews,
  turn,
  user,
} from "../support/reportReviewTurns";

const PRICES = "## Prices\n\n| Material | Price |\n| --- | --- |\n| Block | 6 300 |\n\n";
const PRICED = `${PRICES}## Conclusion\n\nA block costs 6 300 rub.\n`;
const REPRICED = PRICES.replace("6 300", "5 350");
const section = (number: number, body: string) =>
  `<section number="${number}">\n${body}\n</section>`;

describe("deep research report consistency", () => {
  it("publishes a conclusion rewritten to agree with the revised table, in one extra call and one commit of the draft", async () => {
    const chat = new PlanAndReportModel();
    chat.reportBody = PRICED;
    chat.reviewReplies = [remarksReply([1, "Wrong price."])];
    chat.revisionReplies = [section(1, REPRICED.trim())];
    chat.reconcileReplies = [section(2, "## Conclusion\n\nA block costs 5 350 rub.")];
    const port = storedResearch(collectedResearch());

    const { answer } = await turn(chat, port);

    expect(answer!.answer).toContain("| Block | 5 350 |");
    expect(answer!.answer).toContain("A block costs 5 350 rub.");
    expect(answer!.answer).not.toContain("6 300");
    expect([chat.reviews.length, chat.revisions.length, chat.reconciles.length]).toEqual([2, 1, 1]);
    const [request] = chat.reconciles;
    expect(user(request!)).toContain("| Block | 5 350 |");
    expect(user(request!)).toContain('<remark section="2">');
    expect(user(request!)).toContain("<quote>A block costs 6 300 rub.</quote>");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    const drafts = reviews(port).map((review) => review.draft);
    expect(drafts.filter((draft) => draft !== PRICED)).toHaveLength(2);
    expect(drafts.indexOf(drafts.find((draft) => draft !== PRICED)!)).toBe(
      reviews(port).findIndex((review) => review.rounds[0]?.revised),
    );
    expect(drafts.at(-1)).toBe(`${REPRICED}## Conclusion\n\nA block costs 5 350 rub.\n`);
  });

  it("publishes the first revision when the pass fails, comes back cut or cannot be read", async () => {
    const replies = [
      () => {
        throw new Error("Model down");
      },
      { cut: section(2, "## Conclusion\n\nA block costs 5 350 rub.") },
      "Both sections agree.",
    ];
    for (const reply of replies) {
      const chat = new PlanAndReportModel();
      chat.reportBody = PRICED;
      chat.reviewReplies = [remarksReply([1, "Wrong price."])];
      chat.revisionReplies = [section(1, REPRICED.trim())];
      chat.reconcileReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect(chat.reconciles).toHaveLength(1);
      expect(answer!.answer).toContain("| Block | 5 350 |");
      expect(answer!.answer).toContain("A block costs 6 300 rub.");
      for (const state of port.commits.slice(0, -1)) storedResearch(state);
      expect(reviews(port).at(-1)).toMatchObject({ rounds: [{ revised: true }], done: true });
    }
  });

  it("makes the report agree after the revision that follows a fix branch in auto mode", async () => {
    const chat = new PlanAndReportModel();
    chat.reportBody =
      "## Answer\n\nThe tide was 6 300 mm.\n\n## Dates\n\nA tide of 6 300 mm was seen.\n";
    chat.reviewReplies = [researchReply(CHECK)];
    chat.revisionReplies = [
      section(2, "## Dates\n\nA tide of 5 350 mm was seen [source-1:revision-1]."),
    ];
    chat.reconcileReplies = [section(1, "## Answer\n\nThe tide was 5 350 mm.")];
    const port = storedResearch(anchored());
    const { rounds, request, service } = agents();

    const { answer } = await turn(chat, port, "continue", request, service);

    expect(rounds.tasks).toHaveLength(1);
    expect(chat.reconciles).toHaveLength(1);
    expect(answer!.answer).toContain("The tide was 5 350 mm.");
    expect(answer!.answer).not.toContain("6 300");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
  });
});
