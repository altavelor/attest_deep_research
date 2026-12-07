import { expandShortSourceCitations } from "@application/sources";

const KNOWN = ["source-31:revision-1", "source-31:revision-2", "source-7:revision-1"];

describe("expandShortSourceCitations", () => {
  it.each([
    ["a known revision", "Fact [s31r2].", "Fact [source-31:revision-2].", 0],
    [
      "a list of revisions",
      "Fact [s31r1, s7r1].",
      "Fact [source-31:revision-1][source-7:revision-1].",
      0,
    ],
    ["a source with one known revision", "Fact [s7].", "Fact [source-7:revision-1].", 0],
    ["a source with several known revisions", "Fact [s31].", "Fact .", 1],
    ["a revision that does not exist", "Fact [s31r5].", "Fact .", 1],
    ["a list with one unknown part", "Fact [s7r1 s99r1].", "Fact [source-7:revision-1].", 1],
    ["code", "Use `[s7r1]` here.\n\n```\n[s7r1]\n```", "Use `[s7r1]` here.\n\n```\n[s7r1]\n```", 0],
    ["a link text", "See [s7r1](https://example.test).", "See [s7r1](https://example.test).", 0],
    ["a long handle", "Fact [source-7:revision-1].", "Fact [source-7:revision-1].", 0],
  ])("handles %s", (_name, text, expected, removed) => {
    expect(expandShortSourceCitations(text, KNOWN)).toEqual({ text: expected, removed });
  });
});
