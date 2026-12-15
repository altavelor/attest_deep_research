import { expect, it } from "vitest";

import { splitText } from "@adapters/extractors";

it("splits a 150,000-character paragraph at a one-character stride", () => {
  const text = "x".repeat(150_000);
  const parts = splitText(text, 26, 0, 25, true);
  expect(parts).toHaveLength(149_975);
  expect(parts[0]).toMatchObject({ startOffset: 0, endOffset: 26 });
  expect(parts.at(-1)).toMatchObject({ startOffset: 149_974, endOffset: text.length });
});
