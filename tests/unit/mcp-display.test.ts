import { describe, expect, it } from "vitest";

import {
  boundMcpValue,
  MCP_DISPLAY_DEPTH,
  MCP_DISPLAY_NODE_BUDGET,
  revealMcpHiddenChars,
} from "@core/mcp";

describe("MCP display bounds", () => {
  it("escapes newlines only in names and cuts wide or deep values within the budget", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < MCP_DISPLAY_DEPTH + 5; i += 1) deep = [deep];
    const wide = boundMcpValue({
      items: Array.from({ length: MCP_DISPLAY_NODE_BUDGET * 2 }, () => 1),
    });
    let depth = 0;
    for (let node = boundMcpValue(deep).value; Array.isArray(node); node = node[0]) depth += 1;

    expect([
      revealMcpHiddenChars("a\nb"),
      revealMcpHiddenChars("a\nb", true),
      ["\u{E0041}", "\u{E0100}", "\uFE0F", "\u2028", "\u2029", "\u180E", "\u034F"].map((char) =>
        revealMcpHiddenChars(`x${char}y`),
      ),
      (wide.value as { items: unknown[] }).items.length,
      wide.clipped,
      depth,
      boundMcpValue({ n: 1, b: true, x: null, s: "ok" }),
      boundMcpValue({ tok1: 1, tok2: 2 }, (text) => text.replace(/tok\d/, "***")).clipped,
    ]).toEqual([
      "a\\u000Ab",
      "a\nb",
      [
        "x\\u{E0041}y",
        "x\\u{E0100}y",
        "x\\uFE0Fy",
        "x\\u2028y",
        "x\\u2029y",
        "x\\u180Ey",
        "x\\u034Fy",
      ],
      MCP_DISPLAY_NODE_BUDGET - 2,
      true,
      MCP_DISPLAY_DEPTH,
      { value: { n: 1, b: true, x: null, s: "ok" }, clipped: false },
      true,
    ]);
  });
});
