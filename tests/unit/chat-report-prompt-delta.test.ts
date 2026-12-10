import { lineDelta } from "@apps/obsidian/ui/diagnostics/report/chat/promptDelta";

describe("lineDelta", () => {
  it("compares distinct non-blank lines without order, line ending and cache aside", () => {
    expect(lineDelta("a\n\n  \nb\nc\nc\nd", "b\n\nnew\nnew\na\n \nnext")).toEqual({
      added: ["new", "next"],
      same: 2,
      removed: 2,
    });
    expect(lineDelta("a\r\nb\r\n", "a\nb\nc\r\nd")).toEqual({
      added: ["c", "d"],
      same: 2,
      removed: 0,
    });
    const first = lineDelta("p\nq", "q\nr");
    first.added.push("tampered");
    expect(lineDelta("p\nq", "q\nr")).toEqual({ added: ["r"], same: 1, removed: 1 });
    expect(lineDelta("", "\n \n")).toEqual({ added: [], same: 0, removed: 0 });
  });

  it("forgets the remembered pairs once their characters would exceed the bound", async () => {
    vi.resetModules();
    const { lineDelta: freshDelta } =
      await import("@apps/obsidian/ui/diagnostics/report/chat/promptDelta");
    const split = vi.spyOn(String.prototype, "split");
    const comparisons = (previous: string, next: string) => {
      const before = split.mock.calls.length;
      freshDelta(previous, next);
      return (split.mock.calls.length - before) / 2;
    };
    const half = "h".repeat(1_000_000);
    const pair = (mark: string) => [mark.repeat(1_000_000), `${mark}${half.slice(1)}`] as const;
    const [firstPrevious, firstNext] = pair("1");
    const [secondPrevious, secondNext] = pair("2");

    try {
      expect(comparisons(firstPrevious, firstNext)).toBe(1);
      expect(comparisons(secondPrevious, secondNext)).toBe(1);
      expect(comparisons(firstPrevious, firstNext)).toBe(0);
      expect(comparisons("x", "y")).toBe(1);
      expect(comparisons(firstPrevious, firstNext)).toBe(1);
      expect(comparisons("x", "y")).toBe(0);
      expect(comparisons(firstPrevious, firstNext)).toBe(0);
    } finally {
      split.mockRestore();
    }
  });
});
