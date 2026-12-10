import {
  instantSystemParts,
  snapshotInstantPrompt,
} from "@application/use-cases/research/instantPromptSnapshot";
import { ASK_CLARIFICATION_TOOL, CATALOGUE_TOOL_NAMES } from "@core/agent";
import { joinPromptParts } from "@core/diagnosticsPrompt";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import type { RetrievedChunk } from "@core/model";
import { buildResearchPromptParts, buildThinkingResearchPrompt } from "@core/research";
import { promptFromRounds } from "@apps/obsidian/ui/diagnostics/report/promptFromRounds";
import { redactPromptSections } from "@apps/obsidian/ui/diagnostics/report/promptSections";
import { runPromptOf } from "@apps/obsidian/ui/diagnostics/report/runData";

const chunk: RetrievedChunk = {
  id: "c1",
  text: "evidence text",
  score: 1,
  contentHash: "h",
  source: { id: "s", kind: "markdown", title: "A", path: "A.md", headingPath: [] },
};

const registry = {
  catalog: [{ id: "r1" }],
  catalogText: "one revision",
  relevantEvidence: [chunk],
};

function readThroughReport(prompt: RunPromptSnapshot): RunPromptSnapshot {
  return redactPromptSections(runPromptOf(prompt)!);
}

describe("prompt section reader guard", () => {
  it("keeps every section mark of the Thinking and Instant builders through the report reader", () => {
    const tools = [...CATALOGUE_TOOL_NAMES, ASK_CLARIFICATION_TOOL];
    const thinking = buildThinkingResearchPrompt({
      question:
        "Compile a knowledge base: compare the documents, find contradictions, " +
        "download the pdf and chart the numbers",
      requiredTools: [],
      chatHistory: [{ role: "user", content: "earlier" }],
      explicitEvidence: [chunk],
      attachedFiles: [{ path: "Notes/A.md", coverage: "full" }],
      subAgentSessions: [
        { sessionId: "s-1", title: "Task", state: "finished", lastRunId: "r", attempt: 1 },
      ],
      conversationRegistry: registry as never,
      toolContext: {
        availableTools: tools,
        indexDescription: "Indexed material",
        parallelToolCalls: true,
      },
    });
    const rounds = [
      {
        round: 1,
        toolChoice: "auto",
        messages: thinking.messages.map((message) => ({
          role: message.role,
          chars: message.content.length,
          content: message.content,
        })),
      },
    ];
    const thinkingRead = redactPromptSections(promptFromRounds(rounds, thinking.systemSections)!);

    const instantOptions = {
      question: "Why?",
      evidence: [chunk],
      explicitEvidence: [chunk],
      graphEvidence: [chunk],
      retrievedEvidence: [chunk],
      webEvidence: [chunk],
      conversationRegistry: registry as never,
      retrievalDiagnostics: "diag",
      maxEvidenceItems: 8,
      attachedFiles: [{ path: "Notes/A.md", coverage: "full" as const }],
      noteToolsAvailable: true,
    };
    const systemParts = instantSystemParts(
      { indexDescription: "Indexed material", noteToolNames: ["list_notes"] },
      "partial",
    );
    const input = joinPromptParts(buildResearchPromptParts(instantOptions), "\n\n");
    const instantRead = readThroughReport(
      snapshotInstantPrompt(instantOptions, systemParts, input.text),
    );
    const system = joinPromptParts(systemParts, "\n\n");

    expect(thinking.systemSections.length).toBeGreaterThan(25);
    expect(thinkingRead.system?.sections).toHaveLength(thinking.systemSections.length);
    expect(system.sections.length).toBeGreaterThan(4);
    expect(instantRead.system?.sections).toHaveLength(system.sections.length);
    expect(input.sections.length).toBeGreaterThan(8);
    expect(instantRead.input[0].sections).toHaveLength(input.sections.length);
  });
});
