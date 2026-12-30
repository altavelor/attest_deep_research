import {
  preflightScope,
  type ResearchSources,
} from "@application/use-cases/research/deep-research/deepResearchTurns";

const NONE: ResearchSources = { toolCalls: true, index: false, web: false, mcp: false };

describe("deep research preflight scope", () => {
  it("admits a chat with no built-in source only through an offered MCP tool", () => {
    expect(preflightScope("none", { ...NONE, mcp: true })).toBe("mcpOnly");
    expect(preflightScope("indexAndWeb", { ...NONE, mcp: true })).toBe("mcpOnly");
    expect(preflightScope("indexAndWeb", { ...NONE, web: true, mcp: true })).toBe("webOnly");
    expect(preflightScope("indexAndWeb", { ...NONE, index: true, web: true, mcp: true })).toBe(
      "indexAndWeb",
    );
    expect(preflightScope("webOnly", { ...NONE, index: true, mcp: true })).toBe("mcpOnly");
    expect(() => preflightScope("indexOnly", NONE)).toThrow(
      "Deep Research needs a readable source for this chat's search mode.",
    );
    expect(() => preflightScope("none", { ...NONE, toolCalls: false, mcp: true })).toThrow(
      "Deep Research needs a model with tool calling.",
    );
  });
});
