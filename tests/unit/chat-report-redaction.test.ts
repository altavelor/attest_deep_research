import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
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
  });
});
