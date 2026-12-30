import { describe, expect, it } from "vitest";

import { splitStreamBlocks } from "@core/chat/streamBlocks";

describe("stream blocks", () => {
  it("settles every block before the last one and leaves the last block as the tail", () => {
    const markdown = "Intro line\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nLast para";

    expect(splitStreamBlocks(markdown)).toEqual({
      settled: ["Intro line", "- one\n- two", "| a | b |\n|---|---|\n| 1 | 2 |"],
      tail: "Last para",
    });
    expect(splitStreamBlocks("")).toEqual({ settled: [], tail: "" });
    expect(splitStreamBlocks("Only\n\n")).toEqual({ settled: [], tail: "Only" });
  });

  it("keeps a code fence whole across its blank lines, open or closed", () => {
    expect(splitStreamBlocks("Before\n\n```js\nlet a;\n\nlet b;\n```\n\nAfter")).toEqual({
      settled: ["Before", "```js\nlet a;\n\nlet b;\n```"],
      tail: "After",
    });
    expect(splitStreamBlocks("Before\n\n~~~\nopen\n\nstill open")).toEqual({
      settled: ["Before"],
      tail: "~~~\nopen\n\nstill open",
    });
  });

  it("joins an indented block after a blank line to the block before it", () => {
    expect(splitStreamBlocks("1. item\n\n    continued\n\nNext")).toEqual({
      settled: ["1. item\n\n    continued"],
      tail: "Next",
    });
  });

  it("keeps the items of one list together across blank lines but splits a list from the text after it", () => {
    expect(splitStreamBlocks("- first\n\n- second\n\n3. third\n\nAfter\n\n- other")).toEqual({
      settled: ["- first\n\n- second\n\n3. third", "After"],
      tail: "- other",
    });
  });

  it("does not split a document that holds a reference or footnote definition", () => {
    const reference = "See [source][ref]\n\nMore text\n\n[ref]: https://example.com";
    const footnote = "Claim[^1]\n\nMore\n\n[^1]: Note";
    const fenced = "Intro\n\n```\n[ref]: not a definition\n```\n\nEnd";

    expect(splitStreamBlocks(reference)).toEqual({ settled: [], tail: reference });
    expect(splitStreamBlocks(footnote)).toEqual({ settled: [], tail: footnote });
    expect(splitStreamBlocks(fenced).settled).toHaveLength(2);
  });

  it("keeps a math block whole across its blank lines", () => {
    expect(splitStreamBlocks("Before\n\n$$\na\n\nb\n$$\n\nAfter")).toEqual({
      settled: ["Before", "$$\na\n\nb\n$$"],
      tail: "After",
    });
  });
});
