import type { ContextDiagnostics, ResearchExecutionStrategy } from "@core/diagnostics";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { TurnItem } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { answeredAt, askedAt, chatReportOf, finishedRun } from "../support/chatReport";

function snapshot(system: string | null, ...input: string[]): RunPromptSnapshot {
  return {
    system: system === null ? null : { text: system, chars: system.length },
    history: null,
    input: input.map((text) => ({ role: "user", text, chars: text.length })),
  };
}

function run(
  executionStrategy: ResearchExecutionStrategy,
  prompt?: RunPromptSnapshot,
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return finishedRun({}, { executionStrategy, ...(prompt ? { prompt } : {}), ...overrides });
}

function reportOf(...runs: (ContextDiagnostics | ContextDiagnostics[] | null)[]) {
  const report = chatReportOf(
    runs.flatMap((saved, index) => [
      askedAt(index * 2),
      ...[saved ?? []].flat().map((diagnostics) => answeredAt(index * 2 + 1, diagnostics)),
    ]),
  );
  const turns = report.stream.filter((item): item is TurnItem => item.kind === "turn");
  return { report, turns };
}

describe("chat report prompts", () => {
  it("lists each mode's system prompt once and compares a turn with the previous turn of its mode", () => {
    const { report, turns } = reportOf(
      run("instant", snapshot("policy\nclock 1")),
      run("instant", snapshot("policy\nclock 1")),
      run("thinking", snapshot("deep policy")),
      run("instant", snapshot("policy\nclock 2")),
      run("instant-fallback", snapshot("policy\nclock 2\nnotice")),
      run("instant", {
        ...snapshot("policy\nclock 2\nnotice\nmore"),
        system: { text: "policy\nclock 2\nnotice\nmore", chars: 9000, truncatedChars: 100 },
      }),
    );

    expect(report.systemPrompts).toEqual([
      { mode: "instant", firstTurn: 1, text: "policy\nclock 1", chars: 14 },
      { mode: "thinking", firstTurn: 3, text: "deep policy", chars: 11 },
    ]);
    expect(turns.map((turn) => turn.prompt?.systemChange)).toEqual([
      null,
      null,
      null,
      { added: ["clock 2"], same: 1, removed: 1, truncated: false },
      { added: ["notice"], same: 2, removed: 0, truncated: false },
      { added: ["more"], same: 3, removed: 0, truncated: true },
    ]);
  });

  it("decides by the last flow, skips Deep Research in the coverage and carries the input as a delta", () => {
    const withHistory = {
      ...snapshot("policy", "intro\nq1"),
      history: { messages: 2, chars: 40 },
    };
    const historyOnly = { ...snapshot(null), history: { messages: 1, chars: 5 } };
    const assistantInput = (text: string): RunPromptSnapshot => ({
      ...snapshot(null),
      input: [{ role: "assistant", text, chars: text.length }],
    });
    const { report, turns } = reportOf(
      run("instant", withHistory),
      run("instant", historyOnly),
      run("instant", snapshot("policy", "intro\nq2")),
      run("thinking", snapshot("deep", "intro\nq1")),
      run("instant", assistantInput("intro\nq3")),
      null,
      run("instant"),
      run("deep-research"),
      [run("instant", snapshot("policy")), run("instant")],
      [run("instant"), run("instant", assistantInput("intro\nq5"))],
    );

    expect(report.coverage.turnsWithoutPrompt).toEqual([7, 9]);
    expect(report.systemPrompts.map((entry) => entry.firstTurn)).toEqual([1, 4]);
    expect(turns.map((turn) => turn.prompt === null)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(turns[0].prompt).toEqual({
      history: { messages: 2, chars: 40 },
      systemChange: null,
      input: [
        {
          role: "user",
          chars: 8,
          first: true,
          change: { added: ["intro", "q1"], same: 0, removed: 0, truncated: false },
        },
      ],
    });
    expect(turns[1].prompt).toEqual({
      history: { messages: 1, chars: 5 },
      systemChange: null,
      input: [],
    });
    expect(turns[2].prompt?.systemChange).toBeNull();
    expect(turns[2].prompt?.input[0]).toMatchObject({
      first: false,
      change: { added: ["q2"], same: 1, removed: 1 },
    });
    expect(turns[3].prompt?.input[0].first).toBe(true);
    expect(turns[4].prompt?.input[0]).toMatchObject({ role: "assistant", first: true });
    expect(turns[9].prompt?.input[0]).toMatchObject({
      first: false,
      change: { added: ["q5"], same: 1, removed: 1 },
    });
  });
});
