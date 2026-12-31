import { runToolLoop } from "@adapters/research-tools";
import { AnswerSynthesisService } from "@application/use-cases/research/AnswerSynthesisService";
import type { ContextDiagnostics } from "@core/diagnostics";
import { collectAsync } from "../support/async";
import { minimalDiagnostics } from "../support/diagnosticReport";
import { fixedNow } from "../support/factories";
import { FakeChatModel } from "../support/researchFakes";

describe("AnswerSynthesisService prompt capture", () => {
  const request = { question: "Why?", evidence: [], citations: [], evidenceLimit: 8 };
  const synthesize = (contextDiagnostics?: ContextDiagnostics, systemPromptAdditions?: string) => {
    const chatModel = new FakeChatModel();
    const service = new AnswerSynthesisService({
      runToolLoop,
      chatModel,
      chatModelName: "qwen",
      chatOptions: {},
      now: fixedNow,
      systemPromptAdditions,
    });
    return collectAsync(
      service.synthesize({
        ...request,
        chatHistory: [{ role: "user", content: "earlier" }],
        fallback: { reason: "tool-loop-exhausted" },
        ...(contextDiagnostics ? { contextDiagnostics } : {}),
      }),
    ).then((events) => ({ events, chatModel }));
  };

  it("adds user instructions to the Instant system message and its recorded sections", async () => {
    const diagnostics = minimalDiagnostics();
    const additions = "Use metric units.\nList open questions.";
    const { chatModel } = await synthesize(diagnostics, additions);
    const system = chatModel.requests[0]!.messages[0]!;
    expect(system.role).toBe("system");
    expect(system.content).toContain("## Citation policy");
    expect(system.content).toContain(`\n\n${additions}\n\n`);
    const section = diagnostics.prompt?.system?.sections?.find(
      ({ id }) => id === "system-prompt-additions",
    );
    expect(section).toBeDefined();
    expect(system.content.slice(section!.start, section!.start + additions.length)).toBe(additions);
  });

  it("stores the prompt in the diagnostics it is given, with the partial-results notice, and nothing without them", async () => {
    const diagnostics = minimalDiagnostics();

    const { events, chatModel } = await synthesize(diagnostics);

    const sent = chatModel.requests[0]!.messages;
    expect(diagnostics.prompt?.system?.text).toBe(sent[0]!.content);
    expect(diagnostics.prompt?.system?.text).toContain("PARTIAL results");
    const sections = diagnostics.prompt!.system!.sections!;
    expect(sections.map((mark) => mark.id)).toEqual([
      "instructions",
      "citation-policy",
      "answer-blocks",
      "date",
      "fallback-notice",
    ]);
    const sentSystem = sent[0]!.content;
    expect(sentSystem).toContain("\n\nIMPORTANT: The research process");
    expect(sentSystem.slice(sections[4]!.start)).toMatch(/^IMPORTANT: The research process/);
    expect(sentSystem.slice(sections[1]!.start)).toMatch(/^## Citation policy/);
    expect(diagnostics.prompt?.history?.messages).toBe(1);
    expect(diagnostics.prompt?.input[0]?.text).not.toContain("Previous chat:");
    expect(sent[1]!.content).toContain("Previous chat:");
    const complete = events.find((event) => event.type === "complete");
    expect(complete).toMatchObject({
      answer: { contextDiagnostics: { prompt: diagnostics.prompt } },
    });
    const { events: bare } = await synthesize();
    expect(bare.find((event) => event.type === "complete")).not.toHaveProperty(
      "answer.contextDiagnostics",
    );
  });
});
