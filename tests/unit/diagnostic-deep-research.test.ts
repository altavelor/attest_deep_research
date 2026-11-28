import { branchRows } from "@apps/obsidian/ui/diagnostics/report/rows";
import { branchTableNode } from "@apps/obsidian/ui/diagnostics/view/branches";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { compact } from "@apps/obsidian/ui/diagnostics/view/tree";
import { researchReport, researchRun, researchWork } from "../support/diagnosticReport";

describe("deep research branch table", () => {
  it("lists the tool counts of each work in the tools cell with the names escaped", () => {
    const report = researchReport({
      works: [
        researchWork({
          runs: [researchRun({ tools: { search_web: 1, find_in_pages: 4, "<b>": 2 } })],
        }),
      ],
    });

    const html = emitHtml(compact([branchTableNode(branchRows(report))]));

    expect(html).toContain("<td>search_web 1, find_in_pages 4, &lt;b&gt; 2</td>");
  });
});
