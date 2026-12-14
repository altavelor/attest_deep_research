import { delegatedPageQuestion, MAX_PAGE_QUESTION_CHARS, turnPageQuestion } from "@core/research";
import { branchTaskText } from "@core/research/deepResearch";

describe("the question loaded pages are read for", () => {
  it("puts the previous user message before the current one and cuts it first", () => {
    const history = [
      { role: "user" as const, content: "Older" },
      { role: "user" as const, content: "p".repeat(MAX_PAGE_QUESTION_CHARS) },
      { role: "assistant" as const, content: "An answer" },
    ];

    expect(turnPageQuestion(" And now? ", history)).toBe(
      `${"p".repeat(MAX_PAGE_QUESTION_CHARS - "And now?".length - 2)}\n\nAnd now?`,
    );
    expect(turnPageQuestion("q".repeat(MAX_PAGE_QUESTION_CHARS + 1), history)).toBe(
      "q".repeat(MAX_PAGE_QUESTION_CHARS),
    );
    expect(turnPageQuestion("Alone?")).toBe("Alone?");
  });

  it("takes a delegated task without what the host composed around a branch task", () => {
    const task = branchTaskText("Why did output fall?\n\nExpected output: causes", "en", true);

    expect(delegatedPageQuestion(task)).toBe("Why did output fall?\n\nExpected output: causes");
    expect(delegatedPageQuestion(` ${"t".repeat(MAX_PAGE_QUESTION_CHARS + 1)} `)).toHaveLength(
      MAX_PAGE_QUESTION_CHARS,
    );
  });
});
