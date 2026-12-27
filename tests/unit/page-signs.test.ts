import { describe, expect, it } from "vitest";

import {
  fitPageToEdge,
  flagPages,
  MAX_INSPECTED_PAGES,
  PAGE_SIGN_LIMITS,
  parsePageRenderLocator,
  replacementRatio,
  type PageFacts,
} from "@core/media";

const fact = (page: number, chars: number, extra: Partial<PageFacts> = {}): PageFacts => ({
  page,
  chars,
  replacementRatio: 0,
  ...extra,
});

describe("flagPages", () => {
  it("flags garbled text, text gaps and large images at their thresholds on both sides", () => {
    const body = [1, 2, 3].map((page) => fact(page, 1000));
    const flagged = flagPages([
      ...body,
      fact(4, 200),
      fact(5, 199),
      fact(6, 1000, { replacementRatio: PAGE_SIGN_LIMITS.garbledRatio }),
      fact(7, 1000, { replacementRatio: 0.11 }),
      fact(8, 1000, { largestImage: { width: 399, height: 900 } }),
      fact(9, 1000, { largestImage: { width: 400, height: 400 } }),
      fact(10, 0),
      fact(11, 100, { replacementRatio: 0.5, largestImage: { width: 800, height: 800 } }),
    ]);

    expect(flagged).toEqual([
      { page: 5, reasons: ["text-gap"] },
      { page: 7, reasons: ["garbled-text"] },
      { page: 9, reasons: ["large-image"] },
      { page: 10, reasons: ["text-gap"] },
      { page: 11, reasons: ["garbled-text", "text-gap", "large-image"] },
    ]);
  });

  it("applies the gap share only from a median of 200, takes the middle of an even count and the private-use bounds", () => {
    const of = (...chars: number[]) => chars.map((count, index) => fact(index + 1, count));
    const gaps = (facts: PageFacts[]) => flagPages(facts).map(({ page }) => page);

    expect(gaps(of(200, 200, 200, 39))).toEqual([4]);
    expect(gaps(of(199, 199, 199, 39))).toEqual([]);
    expect(gaps(of(100, 1000))).toEqual([1]);
    expect(gaps(of(500, 1500))).toEqual([]);
    expect(gaps(of(150, 1000))).toEqual([]);
    const garbled = (text: string) =>
      flagPages([{ page: 1, chars: 500, replacementRatio: replacementRatio(text) }]).length;
    expect(
      [0xdfff, 0xe000, 0xf8ff, 0xf900].map((code) => garbled(String.fromCharCode(code))),
    ).toEqual([0, 1, 1, 0]);
  });

  it("does not flag short pages by length, flags an empty page, ignores pages past the bound", () => {
    expect(flagPages([fact(1, 150), fact(2, 20), fact(3, 150)])).toEqual([]);
    expect(flagPages([fact(1, 150), fact(2, 0)])).toEqual([{ page: 2, reasons: ["text-gap"] }]);
    const many = Array.from({ length: MAX_INSPECTED_PAGES + 3 }, (_, index) => fact(index + 1, 0));
    expect(flagPages(many)).toHaveLength(MAX_INSPECTED_PAGES);
  });
});

describe("replacementRatio", () => {
  it("counts U+FFFD and private-use characters among the non-blank ones", () => {
    expect(replacementRatio("ab\uFFFD\uE001 \n\u{F0000}c")).toBeCloseTo(3 / 6);
    expect(replacementRatio("  \n ")).toBe(0);
    expect(replacementRatio("plain text")).toBe(0);
  });
});

describe("page render rules", () => {
  it("fits the long edge, refuses an unusable size and the pixel bound, and reads only exact locators", () => {
    expect(fitPageToEdge({ width: 600, height: 800 }, 1600)).toEqual({
      scale: 2,
      width: 1200,
      height: 1600,
    });
    expect(fitPageToEdge({ width: 0, height: 800 }, 1600)).toBeUndefined();
    expect(fitPageToEdge({ width: 1e6, height: 1 }, 1600)).toBeUndefined();
    expect(fitPageToEdge({ width: 600, height: 800 }, 10_000)).toBeUndefined();
    expect(parsePageRenderLocator("render:12")).toBe(12);
    expect(parsePageRenderLocator("render:99999")).toBe(99_999);
    expect(parsePageRenderLocator("render:100000")).toBeUndefined();
    expect(parsePageRenderLocator("render:0")).toBeUndefined();
    expect(parsePageRenderLocator("render:1x")).toBeUndefined();
    expect(parsePageRenderLocator("page:1:0")).toBeUndefined();
  });
});
