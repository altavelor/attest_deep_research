import { describe, expect, it } from "vitest";

import {
  replaceReportSections,
  splitReportSections,
} from "@core/research/deepResearch/reportSections";

const REPORT = [
  "Intro line.",
  "",
  "## First",
  "",
  "```md",
  "## not a heading",
  "```",
  "",
  "## Second",
  "Body.",
  "",
].join("\n");

describe("report sections", () => {
  it("splits losslessly, keeping the preamble as a section and fenced headings inside", () => {
    const sections = splitReportSections(REPORT);

    expect(sections.join("")).toBe(REPORT);
    expect(sections).toHaveLength(3);
    expect(sections[0]).toBe("Intro line.\n\n");
    expect(sections[1]).toContain("## not a heading");
    expect(sections[2]).toBe("## Second\nBody.\n");
  });

  it("joins a blank preamble to the first section", () => {
    expect(splitReportSections("\n## One\nText\n## Two\n")).toEqual([
      "\n## One\nText\n",
      "## Two\n",
    ]);
  });

  it("replaces the numbered section and keeps the next heading in its own paragraph", () => {
    const sections = splitReportSections(REPORT);

    const result = replaceReportSections(sections, new Map([[2, "## First\nRewritten."]]));

    expect(result).toBe("Intro line.\n\n## First\nRewritten.\n\n## Second\nBody.\n");

    const last = replaceReportSections(
      splitReportSections("## One\nA\n## Two\nB\n\n\n"),
      new Map([
        [1, "## One\nX"],
        [2, "## Two\nY"],
      ]),
    );
    expect(last).toBe("## One\nX\n\n## Two\nY\n\n\n");
    expect(
      replaceReportSections(
        splitReportSections("## One\nA\n## Two\nB"),
        new Map([[2, "## Two\nY"]]),
      ),
    ).toBe("## One\nA\n## Two\nY");
  });

  it("ignores numbers outside the list and blank replacements", () => {
    const sections = splitReportSections(REPORT);

    const result = replaceReportSections(
      sections,
      new Map([
        [0, "## Zero"],
        [4, "## Four"],
        [2, "  \n"],
      ]),
    );

    expect(result).toBe(REPORT);
  });
});
