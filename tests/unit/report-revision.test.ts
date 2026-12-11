import { describe, expect, it } from "vitest";

import {
  ReportReviewService,
  type ReportSynthesisInput,
} from "@application/use-cases/research/deep-research";
import {
  MAX_REPORT_DRAFT_CHARS,
  checkReportRevision,
  readReportRevision,
  type ReportRemark,
} from "@core/research/deepResearch";
import { researchPlan } from "../support/deepResearch";
import { FakeChatModel } from "../support/researchFakes";

const SECTIONS = ["# Title\n\n", "## One\nAlpha.<br>\n\n", "## Two\nBeta.\n"];

const element = (number: number, body: string) =>
  `<section number="${number}">\n${body}\n</section>`;

function read(raw: string, asked: number[] = [1, 2, 3], cut = false) {
  return readReportRevision({ raw, cut }, SECTIONS, new Set(asked));
}

function check(raw: string, asked: number[] = [1, 2, 3], cut = false) {
  return checkReportRevision({ raw, cut }, SECTIONS, new Set(asked));
}

describe("report revision reply", () => {
  it("puts only the asked sections in place, reading copied prompt escapes but keeping HTML as text", () => {
    const reply = [
      "Here are the sections.",
      element(1, "# Changed title"),
      element(2, " "),
      element(
        3,
        [
          "## Two",
          "Beta &lt; gamma &amp;amp; delta.",
          "&lt;img src=x> </div> &lt;!-- &lt;https://example.com/a> `&lt;b>`",
          "> ```html",
          "> &lt;i>",
          "> ```",
        ].join("\n"),
      ),
      element(3, "## Two\nA second answer."),
      element(9, "## Nine"),
    ].join("\n");

    expect(read(reply, [2, 3, 9])).toBe(
      [
        "# Title\n\n## One\nAlpha.<br>\n\n## Two",
        "Beta < gamma &amp; delta.",
        "&lt;img src=x> &lt;/div> &lt;!-- <https://example.com/a> `<b>`",
        "> ```html",
        "> <i>",
        "> ```\n",
      ].join("\n"),
    );
  });

  it("refuses a cut reply, one without a section element and a rewrite that moves the headings", () => {
    const good = element(2, "## One\nBetter.");
    const stray = `Each goes in <section number="n">.\n${good}`;
    const open = element(3, "## Two\n```\nswallows what follows");

    expect(check(good, [2], true)).toEqual({ failure: "cut" });
    expect(check("## One\nBetter.")).toEqual({ failure: "no-section" });
    expect(check(good, [3])).toEqual({ failure: "no-section" });
    expect(check(stray)).toEqual({ failure: "structure" });
    expect(check(element(2, "Better, without its heading."))).toEqual({ failure: "structure" });
    expect(check(element(2, "## One\nBetter.\n\n## Extra\nMore."))).toEqual({
      failure: "structure",
    });
    expect(check(open)).toEqual({ failure: "open-fence" });
    expect(check(good)).toEqual({ draft: read(good) });
    expect(check(good, [2, 3])).toEqual({ draft: read(good) });

    expect(read(good)).not.toBeNull();
    expect(read(good, [2], true)).toBeNull();
    expect(read("## One\nBetter.")).toBeNull();
    expect(read(element(2, "Better, without its heading."))).toBeNull();
    expect(read(element(2, "## One\nBetter.\n\n## Extra\nMore."))).toBeNull();
    expect(read(element(1, "## A heading for the title block"))).toBeNull();
    expect(read(`${good}\n${element(3, "## Two\n```\nswallows what follows")}`)).toBeNull();
    expect(read(element(2, "## One\nClose it with `</section>` here."))).toBeNull();
    expect(read(`Each goes in <section number="n">.\n${good}`)).toBeNull();
    expect(read(element(2, "## One\nWrite `</section>` after `<section number=`."))).toBeNull();
    expect(
      read(`${"</section>".repeat(15_000)}${'<section number="1">'.repeat(15_000)}`),
    ).toBeNull();
  });

  it("refuses a revision that makes the draft longer than it can be stored", () => {
    const rest = read(element(3, "## Two\n"))!.length;
    const filled = (length: number) => read(element(3, `## Two\n${"a".repeat(length)}`));
    const room = MAX_REPORT_DRAFT_CHARS - rest - 1;

    expect(filled(room)).toHaveLength(MAX_REPORT_DRAFT_CHARS);
    expect(filled(room + 1)).toBeNull();
    expect(check(element(3, `## Two\n${"a".repeat(room + 1)}`))).toEqual({ failure: "too-long" });
  });

  it("rewrites from the writer's request and refuses a draft that would publish as an empty report", async () => {
    const input: ReportSynthesisInput = {
      question: "Tides?",
      plan: researchPlan(),
      findings: [{ title: "Moon", text: "The moon pulls the oceans.", tokens: [] }],
      contested: [],
      verified: [],
      omissions: [],
      now: new Date("2026-01-02T00:00:00.000Z"),
    };
    const remark: ReportRemark = {
      remarkId: "remark-1",
      section: 1,
      quote: "a <b> claim",
      problem: "No </problem> source.",
      needs: "rewrite",
      title: "",
      task: "",
    };
    const model = new FakeChatModel([
      { content: element(1, "The moon pulls the oceans."), isComplete: true },
    ]);
    const service = new ReportReviewService({ chatModel: model, model: "model", chatOptions: {} });

    await expect(service.revise(input, ["A <b> claim."], [remark], 1)).resolves.toBe(
      "The moon pulls the oceans.",
    );

    const [system, user] = model.requests[0]!.messages.map((message) => String(message.content));
    expect(system).toContain("You write a research report");
    expect(system).toContain("Rewrite only the sections that have remarks");
    expect(user).toContain("The moon pulls the oceans.");
    expect(user).toContain('<section number="1">\nA &lt;b> claim.\n</section>');
    expect(user).toContain(
      '<remark section="1">\n<problem>No &lt;/problem> source.</problem>\n<quote>a &lt;b> claim</quote>\n</remark>',
    );

    const empty = new FakeChatModel([
      { content: element(1, "```attest-chart\n{}\n```"), isComplete: true },
    ]);
    await expect(
      new ReportReviewService({ chatModel: empty, model: "model", chatOptions: {} }).revise(
        input,
        ["A claim."],
        [remark],
        1,
      ),
    ).resolves.toBeNull();
  });
});
