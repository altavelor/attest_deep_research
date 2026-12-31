import { DeepResearchTurnRecorder } from "@application/use-cases/research/deep-research/DeepResearchTurnRecorder";
import type { ResearchExecutionContext } from "@application/use-cases/research/strategies/ResearchStrategy";
import type { ResearchStatePort } from "@application/ports/researchState";

describe("DeepResearchTurnRecorder tool results", () => {
  it("keeps the result preview of a built-in call and drops the one of an MCP call or of add_to_index", () => {
    const ctx = {
      request: {},
      question: "q",
      searchMode: "off",
    } as unknown as ResearchExecutionContext;
    const port = { read: () => ({ status: "missing" }) } as unknown as ResearchStatePort;
    const recorder = new DeepResearchTurnRecorder(
      ctx,
      port,
      { name: "model", toolCapabilities: {} as never },
      () => new Date(0),
    );
    for (const [id, name] of [
      ["builtin", "search_vault"],
      ["remote", "mcp_files__read"],
      ["saved", "add_to_index"],
    ]) {
      recorder.observeEvent({
        type: "tool-call-start",
        id: id!,
        name: name!,
        label: name!,
        round: 1,
      });
      recorder.observeEvent({
        type: "tool-call-end",
        id: id!,
        ok: true,
        resultSummary: "secret result",
      });
    }

    const tools = recorder.diagnostics().tools;

    expect(tools.find((tool) => tool.id === "builtin")?.resultPreview).toBe("secret result");
    expect(tools.find((tool) => tool.id === "remote")).not.toHaveProperty("resultPreview");
    expect(tools.find((tool) => tool.id === "saved")).not.toHaveProperty("resultPreview");
  });
});
