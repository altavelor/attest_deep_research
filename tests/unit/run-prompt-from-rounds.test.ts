import { promptFromRounds } from "@apps/obsidian/ui/diagnostics/report/promptFromRounds";
import type { RoundPromptDeltaDiagnostic } from "@core/diagnostics";

type Row = RoundPromptDeltaDiagnostic["messages"][number];

function round(round: number, messages: Row[]): RoundPromptDeltaDiagnostic {
  return { round, toolChoice: "null", messages };
}

const system: Row = { role: "system", chars: 9_000, content: "policy", truncatedChars: 8_994 };
const user = (content: string): Row => ({ role: "user", chars: content.length, content });
const service: Row = { role: "user", chars: 7 };

describe("promptFromRounds", () => {
  it("reads the system text, a history mark and the question from round 1 and ignores later rounds", () => {
    const prompt = promptFromRounds([
      round(2, [user("later")]),
      round(1, [
        system,
        { role: "user", chars: 10, content: "earlier q" },
        { role: "assistant", chars: 30, content: "earlier a" },
        user("question"),
      ]),
    ]);

    expect(prompt).toEqual({
      system: { text: "policy", chars: 9_000, truncatedChars: 8_994 },
      history: { messages: 2, chars: 40 },
      input: [{ role: "user", text: "question", chars: 8 }],
    });
  });

  it("gives nothing without a usable round 1 and keeps the last question with content as the input", () => {
    expect(promptFromRounds(undefined)).toBeNull();
    expect(promptFromRounds([round(2, [user("q")])])).toBeNull();
    expect(promptFromRounds([round(1, [])])).toBeNull();
    expect(
      promptFromRounds([round(1, [{ role: "assistant", chars: 3, content: "abc" }, user("q")])]),
    ).toEqual({
      system: null,
      history: { messages: 1, chars: 3 },
      input: [{ role: "user", text: "q", chars: 1 }],
    });
    expect(promptFromRounds([round(1, [system, user("q1"), service])])).toEqual({
      system: { text: "policy", chars: 9_000, truncatedChars: 8_994 },
      history: { messages: 1, chars: 7 },
      input: [{ role: "user", text: "q1", chars: 2 }],
    });
    expect(promptFromRounds([round(1, [system, service])])).toEqual({
      system: { text: "policy", chars: 9_000, truncatedChars: 8_994 },
      history: { messages: 1, chars: 7 },
      input: [],
    });
    expect(promptFromRounds([round(1, [{ role: "assistant", chars: 3, content: "abc" }])])).toEqual(
      {
        system: null,
        history: { messages: 1, chars: 3 },
        input: [],
      },
    );
  });
});
