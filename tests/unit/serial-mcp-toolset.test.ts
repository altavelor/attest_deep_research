import type { Tool, ToolContext, ToolExecution } from "@core/agent";
import { serialMcpToolset } from "@application/use-cases/research/deep-research/serialMcpToolset";
import { settle } from "../support/async";

function gatedTool(started: string[]) {
  const gates: (() => void)[] = [];
  const tool: Tool = {
    definition: {
      type: "function",
      function: { name: "mcp_tracker_search_issues", description: "", parameters: {} },
    },
    parseInput: (input) => ({ ok: true, value: input }),
    execute: async (_input, context): Promise<ToolExecution<unknown>> => {
      started.push(context.callId);
      await new Promise<void>((resolve) => gates.push(resolve));
      return { ok: true, value: context.callId };
    },
  };
  return { tool, open: () => gates.shift()?.() };
}

function context(callId: string, signal = new AbortController().signal): ToolContext {
  return { callId, signal, emit: () => undefined };
}

describe("serial MCP toolset", () => {
  it("runs calls from concurrent branches one at a time and drops a waiting call on abort", async () => {
    const started: string[] = [];
    const gated = gatedTool(started);
    const full = { text: "full", args: { url: "https://example.com" } };
    const serial = serialMcpToolset({
      tools: [gated.tool],
      sources: () => [],
      fullResult: (callId) => (callId === "a:1" ? full : undefined),
      labelOf: () => undefined,
      diagnostics: () => ({ servers: [], calls: [], omittedTools: 0 }),
    });
    const [tool] = serial.tools;
    expect(serial.fullResult("a:1")).toBe(full);
    const stop = new AbortController();
    const first = tool!.execute({}, context("a:1"));
    const aborted = tool!.execute({}, context("b:1", stop.signal));
    const third = tool!.execute({}, context("c:1"));
    await settle();
    expect(started).toEqual(["a:1"]);
    stop.abort(new DOMException("Stopped", "AbortError"));
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    await settle();
    expect(started).toEqual(["a:1"]);
    gated.open();
    await expect(first).resolves.toEqual({ ok: true, value: "a:1" });
    await settle();
    expect(started).toEqual(["a:1", "c:1"]);
    gated.open();
    await expect(third).resolves.toEqual({ ok: true, value: "c:1" });
  });
});
