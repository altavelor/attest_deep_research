import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchService } from "@application/use-cases/research";

import { createTestSessionManager } from "../support/chatSessions";
import { metricsArtifact, retrieved, webSource } from "../support/factories";

describe("block citations of a finished run", () => {
  it("records the revision only a block cites as used by the answer", async () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    const { manager } = createTestSessionManager({
      createResearchService: () =>
        ({
          answer: async function* answer(request: ResearchRequest) {
            const finalized = request.finalizeAnswer!({
              question: request.question,
              answer: "Done",
              citations: [],
              evidence: [retrieved("web:one", webSource("https://example.org/rate"), "Rate")],
              followUpQuestions: [],
              artifacts: [{ ...metricsArtifact("report-chart-1"), citationIds: ["web:one"] }],
              createdAt,
            });
            yield { type: "complete", answer: finalized };
          },
        }) as unknown as ResearchService,
    });
    const state = manager.createSession({
      chatModelProfileId: "model",
      indexProfileId: "index",
      searchMode: "indexOnly",
      researchMode: "thinking",
    });

    await manager.start(state.sessionId, {
      question: "Rate?",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    });

    expect(state.sourceRegistry.sources[0]?.revisions[0]?.usages).toEqual([
      expect.objectContaining({ citationOffsets: [] }),
    ]);
  });
});
