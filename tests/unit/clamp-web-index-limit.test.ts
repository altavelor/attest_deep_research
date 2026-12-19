import { describe, expect, it } from "vitest";

import { clampWebIndexLimit, WEB_INDEX_CHAT_LIMIT_MB } from "@adapters/settings";

describe("clampWebIndexLimit", () => {
  it("rounds to the step and clamps to both ends of the range", () => {
    expect(clampWebIndexLimit(124, WEB_INDEX_CHAT_LIMIT_MB)).toBe(120);
    expect(clampWebIndexLimit(126, WEB_INDEX_CHAT_LIMIT_MB)).toBe(130);
    expect(clampWebIndexLimit(0, WEB_INDEX_CHAT_LIMIT_MB)).toBe(10);
    expect(clampWebIndexLimit(900, WEB_INDEX_CHAT_LIMIT_MB)).toBe(200);
  });

  it("returns undefined for a value that is not finite", () => {
    expect(clampWebIndexLimit(Number.NaN, WEB_INDEX_CHAT_LIMIT_MB)).toBeUndefined();
    expect(clampWebIndexLimit(Infinity, WEB_INDEX_CHAT_LIMIT_MB)).toBeUndefined();
  });
});
