import {
  elideRoundOnePrompt,
  promptFromRounds,
} from "@apps/obsidian/ui/diagnostics/report/promptFromRounds";
import type { ContextDiagnostics, RoundPromptDeltaDiagnostic } from "@core/diagnostics";
import { minimalDiagnostics } from "../support/diagnosticReport";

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

  it("attaches the stored marks to the system text only and ignores marks of a wrong shape", () => {
    const rows = [round(1, [system, user("question")])];
    const marks = [
      { id: "identity", start: 0 },
      { id: "citation-policy", start: 3 },
    ];

    expect(promptFromRounds(rows, marks)).toEqual({
      system: { text: "policy", chars: 9_000, truncatedChars: 8_994, sections: marks },
      history: null,
      input: [{ role: "user", text: "question", chars: 8 }],
    });
    expect(
      promptFromRounds(rows, [
        { id: "identity", start: 0 },
        { id: "late", start: 6 },
      ])?.system?.sections,
    ).toBeUndefined();
    expect(promptFromRounds(rows, "identity")?.system?.sections).toBeUndefined();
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

describe("elideRoundOnePrompt", () => {
  it("drops the text of round 1 only, keeps roles, sizes and tool fields and never changes its input", () => {
    const tool: Row = {
      role: "assistant",
      chars: 12,
      content: "calling",
      truncatedChars: 3,
      toolCallId: "call-1",
      toolCallNames: ["search"],
    };
    const later = round(2, [user("later text")]);
    const diagnostics: ContextDiagnostics = {
      ...minimalDiagnostics(),
      thinking: {
        policyReason: "thinking-eligible",
        requiredTools: [],
        satisfiedTools: [],
        repairedTools: [],
        rounds: 2,
        totalCalls: 0,
        duplicateCalls: 0,
        duplicatedCost: false,
        promptDeltas: [round(1, [system, tool]), later],
      },
    };

    const elided = elideRoundOnePrompt(diagnostics);

    expect(elided.thinking?.promptDeltas).toEqual([
      {
        ...round(1, []),
        messages: [
          { role: "system", chars: 9_000 },
          { role: "assistant", chars: 12, toolCallId: "call-1", toolCallNames: ["search"] },
        ],
      },
      later,
    ]);
    expect(elided.thinking?.promptDeltas?.[1]).toBe(later);
    expect(diagnostics.thinking?.promptDeltas?.[0].messages[0]).toBe(system);
    const withoutRoundOne = {
      ...diagnostics,
      thinking: { ...diagnostics.thinking!, promptDeltas: [later] },
    };
    expect(elideRoundOnePrompt(withoutRoundOne)).toBe(withoutRoundOne);
    const plain = minimalDiagnostics();
    expect(elideRoundOnePrompt(plain)).toBe(plain);
  });
});
