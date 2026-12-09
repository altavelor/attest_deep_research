import { buildRoundPromptDelta } from "@application/use-cases/research/thinkingPromptLog";
import { MAX_PROMPT_SYSTEM_CHARS } from "@core/diagnosticsPromptTypes";

describe("buildRoundPromptDelta", () => {
  it("cuts a system message at the system cap and every other role at 6000 characters", () => {
    const delta = buildRoundPromptDelta(1, undefined, [
      { role: "system", content: "s".repeat(MAX_PROMPT_SYSTEM_CHARS) },
      { role: "system", content: "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 1) },
      { role: "assistant", content: "a".repeat(6_001) },
    ]);
    const [atCap, aboveCap, assistant] = delta.messages;

    expect(atCap.content).toHaveLength(MAX_PROMPT_SYSTEM_CHARS);
    expect(atCap.truncatedChars).toBeUndefined();
    expect(aboveCap.content).toHaveLength(MAX_PROMPT_SYSTEM_CHARS);
    expect(aboveCap.truncatedChars).toBe(1);
    expect(assistant.content).toHaveLength(6_000);
    expect(assistant.truncatedChars).toBe(1);
  });
});
