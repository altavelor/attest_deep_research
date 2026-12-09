import type { ContextDiagnostics, ResearchExecutionStrategy } from "@core/diagnostics";
import { joinPromptParts } from "@core/diagnosticsPrompt";
import type { PromptSectionMark, RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { applyPrompts } from "@apps/obsidian/ui/diagnostics/report/chat/prompts";
import { collectTurns } from "@apps/obsidian/ui/diagnostics/report/chat/turns";
import { TurnItem } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { answeredAt, askedAt, chatReportOf, finishedRun } from "../support/chatReport";

function snapshot(system: string | null, ...input: string[]): RunPromptSnapshot {
  return {
    system: system === null ? null : { text: system, chars: system.length },
    history: null,
    input: input.map((text) => ({ role: "user", text, chars: text.length })),
  };
}

function sectioned(parts: [string, string][], truncatedChars = 0): RunPromptSnapshot {
  const { text, sections } = joinPromptParts(
    parts.map(([id, partText]) => ({ id, text: partText })),
    "\n\n",
  );
  return {
    ...snapshot(null),
    system: {
      text,
      chars: text.length + truncatedChars,
      sections,
      ...(truncatedChars > 0 ? { truncatedChars } : {}),
    },
  };
}

function marked(text: string, sections: PromptSectionMark[]): RunPromptSnapshot {
  return {
    ...snapshot("policy"),
    input: [{ role: "user", text, chars: text.length, sections }],
  };
}

function run(
  executionStrategy: ResearchExecutionStrategy,
  prompt?: RunPromptSnapshot,
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return finishedRun({}, { executionStrategy, ...(prompt ? { prompt } : {}), ...overrides });
}

function messagesOf(...runs: (ContextDiagnostics | ContextDiagnostics[] | null)[]) {
  return runs.flatMap((saved, index) => [
    askedAt(index * 2),
    ...[saved ?? []].flat().map((diagnostics) => answeredAt(index * 2 + 1, diagnostics)),
  ]);
}

function reportOf(...runs: (ContextDiagnostics | ContextDiagnostics[] | null)[]) {
  const report = chatReportOf(messagesOf(...runs));
  const turns = report.stream.filter((item): item is TurnItem => item.kind === "turn");
  return { report, turns };
}

describe("chat report prompts", () => {
  it("lists each mode's system prompt once and compares a turn with the previous turn of its mode", () => {
    const { report, turns } = reportOf(
      run(
        "instant",
        sectioned(
          [
            ["rules", "policy"],
            ["clock", "clock 1"],
          ],
          6,
        ),
      ),
      run(
        "instant",
        sectioned(
          [
            ["rules", "policy"],
            ["clock", "clock 1"],
          ],
          6,
        ),
      ),
      run("thinking", snapshot("deep policy")),
      run(
        "instant",
        sectioned([
          ["rules", "policy"],
          ["clock", "clock 2"],
        ]),
      ),
      run("instant-fallback", snapshot("policy\nclock 2\nnotice")),
      run(
        "instant",
        sectioned(
          [
            ["rules", "policy"],
            ["clock", "clock 2"],
            ["notice", "notice"],
            ["more", "more"],
          ],
          100,
        ),
      ),
      run(
        "instant",
        sectioned([
          ["rules", "policy"],
          ["clock", "clock 2"],
          ["notice", "notice"],
        ]),
      ),
    );

    expect(report.systemPrompts).toEqual([
      {
        mode: "instant",
        firstTurn: 1,
        text: "policy\n\nclock 1",
        chars: 21,
        truncatedChars: 6,
        sections: [
          { id: "rules", text: "policy\n\n", chars: 8 },
          { id: "clock", text: "clock 1", chars: 7 },
        ],
      },
      { mode: "thinking", firstTurn: 3, text: "deep policy", chars: 11 },
    ]);
    expect(report.systemPrompts[1]).not.toHaveProperty("truncatedChars");
    expect(report.systemPrompts[1]).not.toHaveProperty("sections");
    expect(turns.map((turn) => turn.prompt?.systemChange)).toEqual([
      null,
      null,
      null,
      {
        added: ["clock 2"],
        same: 1,
        removed: 1,
        truncated: true,
        sections: [
          { id: "rules", state: "same", chars: 8, added: [] },
          { id: "clock", state: "changed", chars: 7, added: ["clock 2"] },
        ],
      },
      { added: ["notice"], same: 2, removed: 0, truncated: false },
      { added: ["more"], same: 3, removed: 0, truncated: true },
      {
        added: [],
        same: 3,
        removed: 1,
        truncated: true,
        sections: [
          { id: "rules", state: "same", chars: 8, added: [] },
          { id: "clock", state: "same", chars: 9, added: [] },
          { id: "notice", state: "same", chars: 6, added: [] },
          { id: "more", state: "removed", chars: 4, added: [] },
        ],
      },
    ]);
  });

  it("decides by the last flow, skips Deep Research in the coverage and carries the input as a delta", () => {
    const marks = [
      { id: "instructions", start: 0 },
      { id: "question", start: 6 },
    ];
    const withHistory: RunPromptSnapshot = {
      ...snapshot("policy"),
      input: [{ role: "user", text: "intro\nq1", chars: 20, truncatedChars: 12, sections: marks }],
      history: { messages: 2, chars: 40 },
    };
    const historyOnly = { ...snapshot(null), history: { messages: 1, chars: 5 } };
    const assistantInput = (text: string, truncatedChars = 0): RunPromptSnapshot => ({
      ...snapshot(null),
      input: [{ role: "assistant", text, chars: text.length + truncatedChars }],
    });
    const messages = messagesOf(
      run("instant", withHistory),
      run("instant", historyOnly),
      run("instant", marked("intro\nq2", marks)),
      run("thinking", snapshot(null, "intro\nq1")),
      run("instant", assistantInput("intro\nq3")),
      null,
      run("instant"),
      run("deep-research"),
      [run("instant", snapshot("policy")), run("instant")],
      [run("instant"), run("instant", assistantInput("intro\nq5", 3))],
      run("thinking", snapshot("deep")),
      run("instant", marked("intro\nq6", marks)),
      run("instant", snapshot("policy", "intro\nq7")),
      run("instant", marked("intro\nq8", marks)),
    );
    const report = chatReportOf(messages);
    const turns = report.stream.filter((item): item is TurnItem => item.kind === "turn");

    expect(report.coverage.turnsWithoutPrompt).toEqual([7, 9]);
    expect(report.systemPrompts.map((entry) => entry.firstTurn)).toEqual([1, 11]);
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
      false,
      false,
      false,
      false,
    ]);
    expect(turns[0].prompt).toEqual({
      history: { messages: 2, chars: 40 },
      systemChange: null,
      input: [
        {
          role: "user",
          chars: 20,
          truncatedChars: 12,
          first: true,
          change: {
            added: ["intro", "q1"],
            same: 0,
            removed: 0,
            truncated: true,
            sections: [
              { id: "instructions", state: "new", chars: 6, added: ["intro"] },
              { id: "question", state: "new", chars: 2, added: ["q1"] },
            ],
          },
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
      change: { added: ["q2"], same: 1, removed: 1, truncated: true },
    });
    expect(turns[2].prompt?.input[0].change.sections).toEqual([
      { id: "instructions", state: "same", chars: 6, added: [] },
      { id: "question", state: "changed", chars: 2, added: ["q2"] },
    ]);
    expect(turns[2].prompt?.input[0]).not.toHaveProperty("truncatedChars");
    expect(turns[3].prompt?.input[0].first).toBe(true);
    expect(turns[3].prompt?.input[0].change).not.toHaveProperty("sections");
    expect(turns[4].prompt?.input[0]).toMatchObject({ role: "assistant", first: true });
    expect(turns[9].prompt?.input[0]).toMatchObject({
      first: false,
      truncatedChars: 3,
      change: { added: ["q5"], same: 1, removed: 1, truncated: true },
    });
    expect(turns[9].prompt?.input[0].change).not.toHaveProperty("sections");
    expect(turns[10].prompt?.systemChange).toBeNull();
    expect(turns[11].prompt?.input[0].change.sections).toHaveLength(2);
    expect(turns[12].prompt?.input[0].change).not.toHaveProperty("sections");
    expect(turns[13].prompt?.input[0].change).not.toHaveProperty("sections");
  });

  it("returns new turn items and files turns without a mode under the unknown key", () => {
    const withHistory: RunPromptSnapshot = {
      ...snapshot("policy", "intro"),
      history: { messages: 2, chars: 40 },
    };
    const items = collectTurns(
      messagesOf(run("instant", withHistory), run("instant", snapshot("policy", "intro"))),
      false,
    ).map((turn) => Object.freeze(turn.item));
    const flows = items.map((item) => [...item.flows]);

    const applied = applyPrompts(items);

    expect(items.map((item) => item.prompt)).toEqual([null, null]);
    expect(items.map((item) => item.flows)).toEqual(flows);
    expect(applied.turns[0]).not.toBe(items[0]);
    expect(applied.turns[0].prompt?.history).toEqual({ messages: 2, chars: 40 });
    expect(applied.turns[0].prompt?.history).not.toBe(items[0].flows[0].prompt?.history);

    const unknown = applyPrompts(items.map((item) => ({ ...item, mode: null })));
    expect(unknown.systemPrompts.map((entry) => entry.mode)).toEqual(["unknown"]);
    expect(unknown.turns[1].prompt?.input[0].first).toBe(false);
  });
});
