import type { McpToolApproval } from "./profile";

/** Decides whether a model-initiated MCP call must wait for the user; the read-only hint is advisory and never lifts the question in `ask` mode. */
export function mcpNeedsApproval(mode: McpToolApproval, readOnly: boolean): boolean {
  if (mode === "allow-all") return false;
  if (mode === "allow-read-only") return !readOnly;
  return true;
}
