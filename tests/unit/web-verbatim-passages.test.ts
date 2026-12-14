import { extractsPerPage, selectVerbatimPassages } from "@core/web";

const limits = { maxExtracts: 8, maxChars: 600 };

describe("selectVerbatimPassages", () => {
  it("returns the page's own wording and offset for a quote that differs only in whitespace, in reading order", () => {
    const text =
      "Intro line.\n\nThe  rate was\n 4.5 percent in 2024.   Later: the board met on Monday.";

    const extracts = selectVerbatimPassages(
      text,
      ["the board met on Monday", "The rate was 4.5 percent in 2024."],
      limits,
    );

    expect(extracts).toEqual([
      { offset: 13, text: "The  rate was\n 4.5 percent in 2024." },
      { offset: text.indexOf("the board"), text: "the board met on Monday" },
    ]);
    expect(extracts.every((entry) => text.includes(entry.text))).toBe(true);
  });

  it("drops altered, invented, non-string, too short and overlapping candidates", () => {
    const text = "The committee approved the budget of 12 million euros on Friday.";

    const extracts = selectVerbatimPassages(
      text,
      [
        "The committee approved the budget of 14 million euros",
        "THE COMMITTEE APPROVED THE BUDGET",
        "an invented sentence that is not there",
        42,
        null,
        "budget",
        "approved the budget of 12 million",
        "the budget of 12 million euros on Friday.",
      ],
      limits,
    );

    expect(extracts).toEqual([{ offset: 14, text: "approved the budget of 12 million" }]);
    const flooded = [
      ...Array<string>(64).fill("a quote that is not on the page"),
      "approved the budget",
    ];
    expect(selectVerbatimPassages(text, flooded, limits)).toEqual([]);
    expect(selectVerbatimPassages("😀abcdefghijk", ["\ude00abcdefghijk"], limits)).toEqual([
      { offset: 0, text: "😀abcdefghijk" },
    ]);
  });

  it("bounds the extracts by count and length, and shares the count among pages with at least five each", () => {
    const sentences = Array.from({ length: 12 }, (_, index) => `Sentence number ${index} is here.`);
    const text = sentences.join(" ");

    const bounded = selectVerbatimPassages(text, sentences, { maxExtracts: 3, maxChars: 600 });
    const cut = selectVerbatimPassages(text, [text], { maxExtracts: 3, maxChars: 40 });

    expect(bounded.map((entry) => entry.text)).toEqual(sentences.slice(0, 3));
    expect(cut).toEqual([{ offset: 0, text: text.slice(0, 40).trimEnd() }]);
    const emoji = `ab${"😀".repeat(30)}`;
    expect(selectVerbatimPassages(emoji, [emoji], { maxExtracts: 1, maxChars: 21 })).toEqual([
      { offset: 0, text: `ab${"😀".repeat(9)}` },
    ]);
    expect([1, 2, 4, 5, 10].map(extractsPerPage)).toEqual([8, 5, 5, 5, 5]);
  });
});
