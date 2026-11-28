import { branchRows } from "@apps/obsidian/ui/diagnostics/report/rows";
import { branchTableNode } from "@apps/obsidian/ui/diagnostics/view/branches";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { deepResearchNode } from "@apps/obsidian/ui/diagnostics/view/sections/deepResearch";
import { compact } from "@apps/obsidian/ui/diagnostics/view/tree";
import { plainText, rowTexts } from "../support/reportTree";
import { researchReport, researchRun, researchWork } from "../support/diagnosticReport";

describe("deep research branch table", () => {
  it("lists the tool counts of each work as tags with the names escaped", () => {
    const report = researchReport({
      works: [
        researchWork({
          runs: [researchRun({ tools: { search_web: 1, find_in_pages: 4, "<b>": 2 } })],
        }),
      ],
    });

    const html = emitHtml(compact([branchTableNode(branchRows(report))]));

    expect(html).toContain(
      '<div class="dr-branch-tools"><span class="dr-tag">search_web 1</span><span class="dr-tag">find_in_pages 4</span><span class="dr-tag">&lt;b&gt; 2</span></div>',
    );
  });
});

describe("deep research plan card", () => {
  it("lists the planned branches that are records and nothing for lists that are missing or hold null", () => {
    const plan = { revision: 1, preset: "fast", limits: {} };
    const branch = {
      branchId: "b-1",
      title: "T",
      sourceScope: "web",
      priority: "high",
      enabled: true,
    };
    const card = (branches: unknown, others: object = {}) =>
      deepResearchNode({
        ...researchReport().deepResearch!,
        plan: { ...plan, branches },
        ...others,
      } as never);

    expect(
      rowTexts(card([null, branch, 5, { branchId: "b-2", title: {}, sourceScope: "web" }])),
    ).toEqual([
      ["Branch", "Title", "Scope", "Priority", "Enabled"],
      ["b-1", "T", "web", "high", "true"],
      ["b-2", "—", "web", "—", "—"],
    ]);
    const without = card("x", { hypotheses: "x", cycleDecisions: [null] });
    expect(rowTexts(without)).toEqual([["Branch", "Title", "Scope", "Priority", "Enabled"]]);
    expect(plainText(without!)).not.toContain("Hypotheses");
    expect(plainText(without!)).not.toContain("Cycles");
  });
});
