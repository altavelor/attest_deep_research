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

  it("hides a block that is still being written", () => {
    const shown = hideBlockFences('Before.\n\n```attest-chart\n{"title": "Ra');

    expect(shown.trim()).toBe("Before.");
  });
});
