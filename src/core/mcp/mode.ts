import type { ResearchMode } from "@core/research";

/** Tells whether a chat in the research mode offers MCP servers: Thinking and Deep research do, Instant does not. */
export function mcpAvailableInMode(mode: ResearchMode): boolean {
  return mode === "thinking" || mode === "deep-research";
}
