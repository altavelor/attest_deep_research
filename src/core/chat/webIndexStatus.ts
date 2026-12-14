import type { ResearchExecutionStrategy } from "@core/diagnostics";
import type { ResearchPreset } from "@core/research/deepResearch";
import { readsPagesThroughIndex } from "@core/research/ResearchExecutionPolicy";

export type WebIndexStatus =
  | { kind: "on"; model: string }
  | { kind: "off" }
  | { kind: "instant" }
  | { kind: "economy" }
  | { kind: "no-model" };

export interface WebIndexStatusInputs {
  enabled: boolean;
  strategy: ResearchExecutionStrategy;
  thinkingLevel: ResearchPreset;
  model?: string;
}

/** Says whether the next web run of a chat would use the web index, and if not, why. */
export function decideWebIndexStatus({
  enabled,
  strategy,
  thinkingLevel,
  model,
}: WebIndexStatusInputs): WebIndexStatus {
  if (!enabled) return { kind: "off" };
  if (!readsPagesThroughIndex(strategy, thinkingLevel)) {
    return { kind: strategy === "thinking" ? "economy" : "instant" };
  }
  return model ? { kind: "on", model } : { kind: "no-model" };
}
