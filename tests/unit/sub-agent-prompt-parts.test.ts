import {
  buildSubAgentFraming,
  buildThinkingResearchMessages,
  splitSystemPrompt,
} from "@core/research";

const rows = (content: string) =>
  splitSystemPrompt(content).map(({ kind, title, text }) => [kind, title, text]);

describe("system prompt parts", () => {
  it("splits a system prompt before every section heading and keeps the framing whole", () => {
    const preamble = "Rules.\n##Not\n ## not\ninline ## not\n\n";
    const framing = `${buildSubAgentFraming({ maxSearches: 3 })}\n## Not a section`;
    const real = String(
      buildThinkingResearchMessages({
        question: "Q",
        requiredTools: [],
        toolContext: { availableTools: ["search_web", "fetch_web_page"] },
      })[0]!.content,
    );

    expect(rows(`${preamble}## First \nBody ### deeper\n\n## Second\n`)).toEqual([
      ["rules", null, preamble],
      ["section", "First", "## First \nBody ### deeper\n\n"],
      ["section", "Second", "## Second\n"],
    ]);
    expect(rows("## Only\ntext")).toEqual([["section", "Only", "## Only\ntext"]]);
    expect(rows(framing)).toEqual([["framing", null, framing]]);
    const parts = splitSystemPrompt(real);
    const headings = real.split("\n").filter((line) => line.startsWith("## "));
    expect(parts.map((part) => part.title)).toEqual([
      null,
      ...headings.map((line) => line.slice(3)),
    ]);
    expect(parts.map((part) => part.text).join("")).toBe(real);
  });

  it("recognises nothing in a system text without a section heading or the framing", () => {
    expect(["", "Plain rules.\n##Not\n  ## indented\ninline ## text"].flatMap(rows)).toEqual([]);
  });
});
