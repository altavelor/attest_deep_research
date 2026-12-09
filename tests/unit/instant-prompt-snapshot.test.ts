import { snapshotInstantPrompt } from "@application/use-cases/research/instantPromptSnapshot";
import { buildResearchPrompt, type BuildResearchPromptOptions } from "@core/research";

describe("snapshotInstantPrompt", () => {
  const base: BuildResearchPromptOptions = { question: "Why?", evidence: [], maxEvidenceItems: 8 };

  it("records the system text, the input without the previous-chat block and the size of that block", () => {
    const withHistory = {
      ...base,
      chatHistory: [
        { role: "user" as const, content: "first question" },
        { role: "assistant" as const, content: "first answer" },
      ],
    };
    const prompt = buildResearchPrompt(withHistory);
    const bare = buildResearchPrompt(base);

    const snapshot = snapshotInstantPrompt(withHistory, "SYSTEM", prompt);

    expect(prompt).toContain("Previous chat:");
    expect(snapshot.system).toEqual({ text: "SYSTEM", chars: 6 });
    expect(snapshot.input).toEqual([{ role: "user", text: bare, chars: bare.length }]);
    expect(snapshot.history).toEqual({ messages: 2, chars: prompt.length - bare.length });
    expect(snapshotInstantPrompt(base, "SYSTEM", bare).history).toBeNull();
  });
});
