import { fitEscapedTexts } from "@core/research/deepResearch/taskBudget";

describe("escaped text budget", () => {
  it("keeps short texts whole, shares the rest evenly among longer ones and cuts between source characters", () => {
    const fitted = fitEscapedTexts(["ab", "😀😀😀😀", "<<<<<<<<"], 14, { markCuts: true });

    expect(fitted).toEqual(["ab", "😀😀…", "&lt;…"]);
    expect(fitEscapedTexts(["aaaa", "bbbb", "cccc"], 2, { markCuts: true })).toEqual([
      "",
      "…",
      "…",
    ]);
  });
});
