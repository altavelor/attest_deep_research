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
    durationMs: number;
  };
  terminalReason: string | null;
  evidenceCount: number;
  admittedEvidence?: number;
  unavailableCitations?: number;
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
