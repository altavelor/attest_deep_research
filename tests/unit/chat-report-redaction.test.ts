import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
import { redactPromptSections } from "@apps/obsidian/ui/diagnostics/report/promptSections";
import { joinPromptParts } from "@core/diagnosticsPrompt";
import { answeredAt, askedAt, changedAt, finishedRun } from "../support/chatReport";

describe("chat report redaction", () => {
  it("redacts a secret in the title, a question, the setting values, a run id and a time", () => {
    const report = buildChatDiagnosticReport({
      title: "Chat token=title-secret",
      messages: [
        askedAt(0, "Why does api_key=question-secret fail?"),
        answeredAt(
          1,
          finishedRun(
            {},
            {
              prompt: {
                system: { text: "Rules\ntoken=system-secret", chars: 25 },
                history: null,
                input: [{ role: "user", text: "Ask\napi_key=input-secret", chars: 24 }],
              },
            },
          ),
        ),
        { ...askedAt(5), createdAt: "token=turn-at-secret" },
      ],
      journal: {
        entries: [
          {
            kind: "baseline",
            at: "token=baseline-at-secret",
            values: { chatModelProfileId: "password=base-secret" },
          },
          changedAt(1, "indexProfileId", "Bearer from-secret", "secret=to-secret"),
          changedAt(2, "thinkingLevel", "fast", "deep", "token=during-secret"),
        ],
        omitted: 3,
      },
      running: false,
    });
    const raw = JSON.stringify(report);

    for (const secret of [
      "title-secret",
      "question-secret",
      "base-secret",
      "from-secret",
      "to-secret",
      "during-secret",
      "turn-at-secret",
      "baseline-at-secret",
      "system-secret",
      "input-secret",
    ]) {
      expect(raw).not.toContain(secret);
    }
    expect(report.stream[0]).toMatchObject({ question: "Why does api_key=[redacted] fail?" });
    expect(report.stream[1]).toMatchObject({ changes: [{}, { during: "token=[redacted]" }] });
    expect(report.systemPrompts[0].text).toBe("Rules\ntoken=[redacted]");
    expect(report.stream[0]).toMatchObject({
      prompt: { input: [{ change: { added: ["Ask", "api_key=[redacted]"] } }] },
    });
    expect(report.coverage.recordedFrom).toBe("token=[redacted]");
    expect(report.coverage.journalOmitted).toBe(3);

    const joined = joinPromptParts(
      [
        { id: "rules", text: "Rules" },
        { id: "body", text: "token=middle-secret" },
        { id: "tail", text: "Tail" },
      ],
      "\n\n",
    );
    const marked = { text: joined.text, chars: joined.text.length, sections: joined.sections };
    const redacted = redactPromptSections({
      system: marked,
      history: null,
      input: [{ role: "user", ...marked }],
    });
    const plain = { role: "user" as const, text: "token=plain-secret", chars: 18 };
    for (const text of [redacted.system, redacted.input[0]]) {
      expect(text?.text).toBe("Rules\n\ntoken=[redacted]\n\nTail");
      expect(text?.chars).toBe(joined.text.length);
      expect(
        text?.sections?.map((mark) => [mark.id, text.text.slice(mark.start).split("\n")[0]]),
      ).toEqual([
        ["rules", "Rules"],
        ["body", "token=[redacted]"],
        ["tail", "Tail"],
      ]);
    }
    expect(redactPromptSections({ system: null, history: null, input: [plain] }).input[0]).toBe(
      plain,
    );

    const swallowed = joinPromptParts(
      [
        { id: "notes", text: "Notes password:" },
        { id: "next", text: "Next heading" },
      ],
      "\n\n",
    );
    const dropped = redactPromptSections({
      system: { text: swallowed.text, chars: 29, sections: swallowed.sections },
      history: null,
      input: [],
    });
    expect(dropped.system).toEqual({ text: swallowed.text, chars: 29 });
  });
});
