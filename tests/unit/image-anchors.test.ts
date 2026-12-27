import { describe, expect, it } from "vitest";

import { anchorFor, stripImageAnchors } from "@adapters/web";

describe("image anchors", () => {
  it("removes anchors, reports where each stood and drops a cut one", () => {
    const text = `Harbour ${anchorFor(0)}at dusk.\n\n${anchorFor(12)}Market${anchorFor(3)}`;
    const stripped = stripImageAnchors(text);
    expect(stripped.text).toBe("Harbour at dusk.\n\nMarket");
    expect(
      stripped.anchors.map(({ index, offset }) => [index, stripped.text.slice(offset)]),
    ).toEqual([
      [0, "at dusk.\n\nMarket"],
      [12, "Market"],
      [3, ""],
    ]);
    expect(stripImageAnchors(`Cut ${anchorFor(7).slice(0, -1)}`)).toEqual({
      text: "Cut ",
      anchors: [],
    });
    expect(stripImageAnchors("\uE000x and \uE0011")).toEqual({
      text: "\uE000x and \uE0011",
      anchors: [],
    });
  });
});
