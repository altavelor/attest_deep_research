import { joinPromptParts, snapshotRunPrompt } from "@core/diagnosticsPrompt";
import {
  MAX_PROMPT_INPUT_CHARS,
  MAX_PROMPT_INPUT_MESSAGES,
  MAX_PROMPT_SYSTEM_CHARS,
} from "@core/diagnosticsPromptTypes";

describe("snapshotRunPrompt", () => {
  it("keeps a system text at the cap whole, cuts one above it and reports the cut only then", () => {
    const atCap = snapshotRunPrompt({ system: "s".repeat(MAX_PROMPT_SYSTEM_CHARS), input: [] });
    const above = snapshotRunPrompt({ system: "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 1), input: [] });

    expect(atCap.system).toEqual({
      text: "s".repeat(MAX_PROMPT_SYSTEM_CHARS),
      chars: MAX_PROMPT_SYSTEM_CHARS,
    });
    expect(above.system?.text).toHaveLength(MAX_PROMPT_SYSTEM_CHARS);
    expect(above.system).toMatchObject({ chars: MAX_PROMPT_SYSTEM_CHARS + 1, truncatedChars: 1 });
    expect(snapshotRunPrompt({ input: [] })).toEqual({ system: null, history: null, input: [] });
  });

  it("keeps the section marks that start before the system cut and drops one that starts at it", () => {
    const text = "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 5);
    const snapshot = snapshotRunPrompt({
      system: text,
      systemSections: [
        { id: "first", start: 0 },
        { id: "last-kept", start: MAX_PROMPT_SYSTEM_CHARS - 1 },
        { id: "at-cut", start: MAX_PROMPT_SYSTEM_CHARS },
        { id: "beyond", start: MAX_PROMPT_SYSTEM_CHARS + 2 },
      ],
      input: [],
    });

    expect(snapshot.system?.sections).toEqual([
      { id: "first", start: 0 },
      { id: "last-kept", start: MAX_PROMPT_SYSTEM_CHARS - 1 },
    ]);
  });

  it("joins the non-empty parts with the separator at the end of the preceding section", () => {
    const joined = joinPromptParts(
      [
        { id: "a", text: "A" },
        { id: "empty", text: "" },
        { id: "c", text: "C" },
      ],
      "\n\n",
    );

    expect(joined).toEqual({
      text: "A\n\nC",
      sections: [
        { id: "a", start: 0 },
        { id: "c", start: 3 },
      ],
    });
    expect(joinPromptParts([], "\n")).toEqual({ text: "", sections: [] });
  });

  it("shares one input budget in order, keeps role and length of a message past it and keeps at most eight messages", () => {
    const history = { messages: 2, chars: 40 };
    const snapshot = snapshotRunPrompt({
      history,
      input: [
        {
          role: "user",
          content: "a".repeat(MAX_PROMPT_INPUT_CHARS - 1),
          sections: [{ id: "all", start: 0 }],
        },
        {
          role: "tool",
          content: "bc",
          sections: [
            { id: "b", start: 0 },
            { id: "c", start: 1 },
          ],
        },
        { role: "assistant", content: "d", sections: [{ id: "spent", start: 0 }] },
      ],
    });

    expect(snapshot.history).toEqual(history);
    expect(snapshot.input).toEqual([
      {
        role: "user",
        text: "a".repeat(MAX_PROMPT_INPUT_CHARS - 1),
        chars: MAX_PROMPT_INPUT_CHARS - 1,
        sections: [{ id: "all", start: 0 }],
      },
      { role: "tool", text: "b", chars: 2, truncatedChars: 1, sections: [{ id: "b", start: 0 }] },
      { role: "assistant", text: "", chars: 1, truncatedChars: 1 },
    ]);
    const many = snapshotRunPrompt({
      input: Array.from({ length: MAX_PROMPT_INPUT_MESSAGES + 1 }, () => ({
        role: "user" as const,
        content: "x",
      })),
    });
    expect(many.input).toHaveLength(MAX_PROMPT_INPUT_MESSAGES);
  });
});
