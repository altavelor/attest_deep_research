import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
import { askedAt, changedAt } from "../support/chatReport";
import { isoAt } from "../support/diagnosticReport";

describe("chat report redaction", () => {
  it("redacts a secret in the title, a question and the setting values", () => {
    const report = buildChatDiagnosticReport({
      title: "Chat token=title-secret",
      messages: [askedAt(0, "Why does api_key=question-secret fail?")],
      journal: {
        entries: [
          {
            kind: "baseline",
            at: isoAt(0),
            values: { chatModelProfileId: "password=base-secret" },
          },
          changedAt(1, "indexProfileId", "Bearer from-secret", "secret=to-secret"),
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
    ]) {
      expect(raw).not.toContain(secret);
    }
    expect(report.stream[1]).toMatchObject({ question: "Why does api_key=[redacted] fail?" });
    expect(report.coverage.journalOmitted).toBe(3);
  });
});
