export const MAX_STAGE_ENTRIES = 12;

export interface RunUsageDiagnostics {
  inputTokens: number;
  outputTokens: number;
  requests: number;
  limitedRequests: number;
}
