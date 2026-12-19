import { parentDisplayChain } from "./parentProjection";
import type { ChainItem } from "./model";

/**
 * Counts the steps a finished run shows in the chat timeline: its top-level reasoning
 * and tool-call items after the display projection, and how many of those calls failed.
 */
export function countTimelineSteps(chain: readonly ChainItem[]): { steps: number; failed: number } {
  let steps = 0;
  let failed = 0;
  for (const item of parentDisplayChain(chain)) {
    if (item.kind === "reasoning") steps += 1;
    else if (item.kind === "tool-call") {
      steps += 1;
      if (item.status === "failed") failed += 1;
    }
  }
  return { steps, failed };
}
