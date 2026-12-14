import type { Tool } from "@core/agent";

/** Returns a tool that behaves like the given one except for the replaced members. */
export function decorateTool(tool: Tool, changes: Partial<Tool>): Tool {
  return {
    definition: tool.definition,
    ...(tool.requires ? { requires: (permissions) => tool.requires!(permissions) } : {}),
    ...(tool.pageScope ? { pageScope: tool.pageScope } : {}),
    parseInput: (input) => tool.parseInput(input),
    execute: (input, context) => tool.execute(input, context),
    ...changes,
  };
}
