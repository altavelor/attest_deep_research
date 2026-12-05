import type { WebSourceTally } from "./research/subAgent/webSourceTally";

export const MAX_TRACE_SESSIONS = 12;
export const MAX_TRACE_RUNS = 6;
export const MAX_TRACE_STEPS = 80;
export const MAX_TRACE_TOTAL_STEPS = 1500;
export const MAX_TRACE_TOOL_COUNTS = 20;
export const MAX_TRACE_DROPPED_LABELS = 20;
export const TRACE_DROPPED_LABEL_CHARS = 200;
export const TRACE_ARGS_CHARS = 160;
export const TRACE_LABEL_CHARS = 120;

export interface SubAgentStepTrace {
  kind: "request" | "tool" | "phase";
  round?: number;
  name?: string;
  label?: string;
  status?: "pending" | "complete" | "failed";
  startedAt?: string;
  durationMs?: number;
  argsSummary?: string;
  resultChars?: number;
  failureCode?: string;
  inputTokens?: number;
  outputTokens?: number;
  stopReason?: "complete" | "tool_calls" | "length" | "error";
  message?: string;
}

export interface SubAgentRunTrace {
  runId: string;
  attempt: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
    requestCount: number;
    modelRounds: number;
    toolCalls: number;
    searchCalls?: number;
    toolCounts?: Record<string, number>;
    webSources?: readonly WebSourceTally[];
    durationMs: number;
  };
  terminalReason: string | null;
  evidenceCount: number;
  admittedEvidence?: number;
  unavailableCitations?: number;
  droppedEvidence?: number;
  droppedLabels?: string[];
  steps: SubAgentStepTrace[];
  omittedSteps: number;
}

export interface SubAgentSessionTrace {
  sessionId: string;
  branchId?: string;
  description: string;
  status: string;
  runs: SubAgentRunTrace[];
  omittedRuns: number;
}
