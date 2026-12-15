import { extractAnswerBlocks, hideBlockFences } from "@core/research/deepResearch";
import { describe, expect, it } from "vitest";

const block = JSON.stringify({
  type: "metrics",
  title: "Rate",
  items: [{ label: "Now", value: 17.5 }],
  citationIds: ["source-9:revision-1"],
});

describe("answer blocks", () => {
  it("draws a block of figures no source was checked for where the answer wrote it", () => {
    const written = extractAnswerBlocks(
      `Before.\n\n\`\`\`attest-block\n${block}\n\`\`\`\n\nAfter.`,
    );

    expect(written.markdown).toContain("%%attest-artifact report-chart-1%%");
    expect(written.markdown).not.toContain("attest-block");
    expect(written.blocks).toMatchObject([
      { items: [{ value: 17.5 }], citationIds: ["source-9:revision-1"] },
    ]);
  });

  it("draws a block or a chart the answer labelled json and leaves other json as written", () => {
    const chart = JSON.stringify({
      title: "Rate",
      chartType: "bar",
      series: [{ name: "A", points: [{ x: "2024", y: 3 }] }],
    });
    const other = JSON.stringify({ type: "config", title: "Rate" });
    const empty = JSON.stringify({ type: "timeline", title: "Dates", items: [] });
    const fence = (body: string) => `\`\`\`json\n${body}\n\`\`\``;

    const written = extractAnswerBlocks(
      [fence(block), fence(chart), fence(other), fence(empty), fence("not json")].join("\n\n"),
    );

    expect(written.blocks).toHaveLength(2);
    expect(written.markdown).toContain("%%attest-artifact report-chart-1%%");
    expect(written.markdown).toContain("%%attest-artifact report-chart-2%%");
    for (const kept of [other, empty, "not json"]) expect(written.markdown).toContain(fence(kept));
    expect(written.markdown).not.toContain(chart);
    expect(written.markdown).not.toContain("source-9");
  });

  it("keeps the figures and sources of a block it cannot draw as a table", () => {
    const body = JSON.stringify({
      type: "metrics",
      title: "Shares",
      citationIds: ["web:abc"],
      metrics: [{ label: "Exports", value: "30–50", unit: "%" }],
    });

    const written = extractAnswerBlocks(`\`\`\`attest-block\n${body}\n\`\`\``);

    expect(written).toMatchObject({ blocks: [], rejected: 1 });
    expect(written.markdown).toContain("| Exports | 30–50 | &#37; |");
    expect(written.markdown).toContain("[web:abc]");
  });

  it("keeps each value of such a table under its own column", () => {
    const body = JSON.stringify({
      type: "table",
      title: "Rates",
      columns: [{ label: "Country" }, { label: "2024" }, { label: "2025" }],
      rows: [["France", "", 9]],
      barColumn: 0,
    });

    const written = extractAnswerBlocks(`\`\`\`attest-block\n${body}\n\`\`\``);

    expect(written.markdown).toContain("| France |  | 9 |");
  });

  it("hides a block that is still being written", () => {
    const shown = hideBlockFences('Before.\n\n```attest-chart\n{"title": "Ra');

    expect(shown.trim()).toBe("Before.");
  });
});
