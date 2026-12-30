import { expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { rollbackRefusalText } from "@apps/obsidian/ui/chat/rollbackRefusalText";

it("gives every rollback refusal its own text", () => {
  const { t } = createTranslator("en");
  const texts = (
    [
      "no-turn",
      "first-turn",
      "research-turn",
      "compacted-turn",
      "sub-agent-continued",
      "run-active",
    ] as const
  ).map((refusal) => rollbackRefusalText(refusal, t));

  expect(new Set(texts).size).toBe(6);
  expect(texts.filter((text) => text.startsWith("chat.") || !text)).toEqual([]);
});
