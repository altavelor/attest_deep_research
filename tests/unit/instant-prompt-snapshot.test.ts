import { snapshotInstantPrompt } from "@application/use-cases/research/instantPromptSnapshot";
import { mcpWebSource, retrieved } from "../support/factories";
import { buildResearchPrompt, type BuildResearchPromptOptions } from "@core/research";

describe("snapshotInstantPrompt", () => {
  const base: BuildResearchPromptOptions = { question: "Why?", evidence: [], maxEvidenceItems: 8 };

  const systemParts = [
    { id: "instructions", text: "SYSTEM" },
    { id: "fallback-notice", text: "NOTICE" },
  ];

  it("records the system text, the input without the previous-chat block, their section marks and the size of that block", () => {
    const withHistory = {
      ...base,
      chatHistory: [
        { role: "user" as const, content: "first question" },
        { role: "assistant" as const, content: "first answer" },
      ],
    };
    const prompt = buildResearchPrompt(withHistory);
    const bare = buildResearchPrompt(base);

    const snapshot = snapshotInstantPrompt(withHistory, systemParts, prompt);

    expect(prompt).toContain("Previous chat:");
    expect(snapshot.system).toEqual({
      text: "SYSTEM\n\nNOTICE",
      chars: 14,
      sections: [
        { id: "instructions", start: 0 },
        { id: "fallback-notice", start: 8 },
      ],
    });
    const input = snapshot.input[0]!;
    expect({ text: input.text, chars: input.chars }).toEqual({ text: bare, chars: bare.length });
    const marks = input.sections!;
    expect(marks.map((mark) => mark.id)).not.toContain("history");
    expect(marks.map((mark) => mark.id).slice(0, 2)).toEqual(["instructions", "question"]);
    const questionStart = marks.find((mark) => mark.id === "question")!.start;
    expect(bare.slice(questionStart)).toMatch(/^Question: Why\?/);
    expect(snapshot.history).toEqual({ messages: 2, chars: prompt.length - bare.length });
    expect(snapshotInstantPrompt(base, systemParts, bare).history).toBeNull();
  });

  it("withholds the text of an MCP source from the recorded input but not from the prompt", () => {
    const options: BuildResearchPromptOptions = {
      ...base,
      evidence: [
        retrieved("mcp:a", mcpWebSource({ claimedUrl: "https://example.com/p" }), "SECRET"),
        retrieved("mcp:b", { ...mcpWebSource(), mcp: undefined }, "SECRET"),
      ],
      chatHistory: [{ role: "user", content: "first" }],
    };
    const prompt = buildResearchPrompt(options);

    const snapshot = snapshotInstantPrompt(options, systemParts, prompt);

    expect(prompt).toContain("SECRET");
    expect(JSON.stringify(snapshot)).not.toMatch(/SECRET|example\.com/u);
    const input = snapshot.input[0]!;
    expect(input.text).toContain("[MCP source text withheld]");
    const marks = input.sections!;
    expect(input.text.slice(marks.at(-1)!.start)).toMatch(/^\S/u);
  });
});
