import type { Tool, ToolContext } from "@core/agent";
import type { McpTurnToolset } from "@application/ports";
import { toError } from "@shared";

/**
 * Wraps the MCP tools of one research run so that calls from concurrent branches run one at a
 * time in arrival order. A call whose signal aborts while it waits leaves the queue at once with
 * the abort reason and never reaches the server.
 */
export function serialMcpToolset(toolset: McpTurnToolset): McpTurnToolset {
  let tail: Promise<void> = Promise.resolve();
  const queued = (tool: Tool): Tool => ({
    definition: tool.definition,
    parseInput: (input) => tool.parseInput(input),
    execute: async (input, context) => {
      const previous = tail;
      let release = (): void => undefined;
      const own = new Promise<void>((resolve) => (release = resolve));
      tail = previous.then(() => own);
      try {
        await waitTurn(previous, context);
        return await tool.execute(input, context);
      } finally {
        release();
      }
    },
    ...(tool.requires ? { requires: (permissions) => tool.requires!(permissions) } : {}),
  });
  return {
    tools: toolset.tools.map(queued),
    sources: () => toolset.sources(),
    fullResult: (callId) => toolset.fullResult(callId),
    labelOf: (name, args) => toolset.labelOf(name, args),
    diagnostics: () => toolset.diagnostics(),
  };
}

function waitTurn(previous: Promise<void>, context: ToolContext): Promise<void> {
  const { signal } = context;
  return new Promise<void>((resolve, reject) => {
    const onAbort = () =>
      reject(toError(signal.reason ?? new DOMException("Aborted", "AbortError")));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    void previous.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}
