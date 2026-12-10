import {
  findWebSourceDescriptor,
  planWebWaves,
  webSearchStage,
  type WebSourceActivation,
  type WebSourceCategory,
} from "@core/web";

describe("web search cascade", () => {
  it("is direct below eight distinct URLs and refine from the eighth", () => {
    expect(webSearchStage({ uniqueUrls: 7 })).toBe("direct");
    expect(webSearchStage({ uniqueUrls: 8 })).toBe("refine");
  });

  it("opens with the always sources and the best of distinct categories, then takes the rest in order", () => {
    const candidate = (
      id: string,
      category: WebSourceCategory,
      activation: WebSourceActivation = "auto",
    ) => ({
      descriptor: { ...findWebSourceDescriptor("brave")!, id, category },
      activation,
    });
    const ranked = [
      candidate("a", "serp"),
      candidate("b", "serp"),
      candidate("c", "neural"),
      candidate("d", "neural"),
      candidate("e", "encyclopedia"),
    ];
    const always = candidate("g", "serp", "always");
    const ids = (candidates: typeof ranked, first: number) =>
      planWebWaves(candidates, { first, next: 2 }).map((wave) =>
        wave.map(({ descriptor }) => descriptor.id),
      );

    expect(ids(ranked, 2)).toEqual([["a", "c"], ["b", "d"], ["e"]]);
    expect(ids(ranked, 1)).toEqual([["a"], ["b", "c"], ["d", "e"]]);
    expect(ids([always, ...ranked], 2)).toEqual([["g", "a", "c"], ["b", "d"], ["e"]]);
    expect(ids([always, ...ranked], 1)).toEqual([
      ["g", "a"],
      ["b", "c"],
      ["d", "e"],
    ]);
    expect(ids(ranked.slice(0, 2), 4)).toEqual([["a", "b"]]);
    expect(
      planWebWaves([always, ...ranked], { first: 1, next: 2, cap: 1 }).map((wave) =>
        wave.map(({ descriptor }) => descriptor.id),
      ),
    ).toEqual([["g"], ["a"], ["b", "c"], ["d", "e"]]);
    expect(ids([], 2)).toEqual([]);
  });
});
