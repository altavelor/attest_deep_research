import { lineDelta } from "@apps/obsidian/ui/diagnostics/report/chat/promptDelta";

describe("lineDelta", () => {
  it("compares distinct non-blank lines without order", () => {
    expect(lineDelta("a\n\n  \nb\nc\nc\nd", "b\n\nnew\nnew\na\n \nnext")).toEqual({
      added: ["new", "next"],
      same: 2,
      removed: 2,
    });
    const first = lineDelta("p\nq", "q\nr");
    first.added.push("tampered");
    expect(lineDelta("p\nq", "q\nr")).toEqual({ added: ["r"], same: 1, removed: 1 });
    expect(lineDelta("", "\n \n")).toEqual({ added: [], same: 0, removed: 0 });
  });
});
