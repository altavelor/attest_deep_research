import { ChatToolChoice, PageToolSet, ToolCallingCapabilities } from "@core/agent/tool";
import { ApiFormat } from "@core/agent/protocol";
import { ResearchExecutionStrategy } from "@core/diagnostics";
import type { ResearchPreset } from "./deepResearch";
import { ResearchMode } from "./researchMode";

export type ResearchPolicyReason =
  "instant-selected" | "thinking-eligible" | "deep-research-selected" | "tool-calls-unavailable";

export interface ResearchExecutionPolicyInput {
  mode: ResearchMode;
  capabilities: ToolCallingCapabilities;
  apiFormat?: ApiFormat;
}

export interface ResearchExecutionPolicy {
  strategy: ResearchExecutionStrategy;
  reason: ResearchPolicyReason;
  requiredTools: readonly string[];
  bootstrapChoice: ChatToolChoice;
  parallelToolCalls: boolean;

  supportsSpecificChoice: boolean;
}

export function resolveResearchExecutionPolicy(
  input: ResearchExecutionPolicyInput,
): Readonly<ResearchExecutionPolicy> {
  const base = {
    requiredTools: Object.freeze([] as string[]),
    bootstrapChoice: Object.freeze({ type: "auto" as const }),
    parallelToolCalls: input.capabilities.parallelCalls,
    supportsSpecificChoice: input.capabilities.choiceSpecific,
  };

  if (input.mode === "instant") {
    return freeze({ ...base, strategy: "instant", reason: "instant-selected" });
  }
  if (input.mode === "deep-research") {
    return freeze({ ...base, strategy: "deep-research", reason: "deep-research-selected" });
  }
  if (!input.capabilities.calls) {
    return freeze({
      ...base,
      strategy: "instant-fallback",
      reason: "tool-calls-unavailable",
    });
  }
  return freeze({ ...base, strategy: "thinking", reason: "thinking-eligible" });
}

/** Tells whether a run reads web pages through the chat index, judged by its strategy and Thinking work level. */
export function readsPagesThroughIndex(
  strategy: ResearchExecutionStrategy,
  thinkingLevel: ResearchPreset,
): boolean {
  if (strategy === "deep-research") return true;
  return strategy === "thinking" && thinkingLevel !== "conservative";
}

/** Chooses the page tool set of an indexed run by its Thinking work level or research depth. */
export function pageToolSetFor(level: ResearchPreset): PageToolSet {
  return level === "thorough" ? "full" : "basic";
}

function freeze(policy: ResearchExecutionPolicy): Readonly<ResearchExecutionPolicy> {
  return Object.freeze(policy);
}
