export const MAX_TRACED_WEB_SEARCHES = 20;
export const MAX_TRACED_WEB_SOURCES = 40;

export type WebSearchStage = "direct" | "refine";

export type WebSourceOutcome =
  | "queried"
  | "excluded"
  | "intent-filtered"
  | "health-skipped"
  | "deadline-exceeded"
  | "cancelled"
  | "cached"
  | "failed"
  | "not-needed";

export interface WebSourceDiagnostic {
  sourceId: string;
  label: string;
  activation: "off" | "auto" | "always";
  outcome: WebSourceOutcome;

  started?: boolean;

  requests?: number;

  queryOrder?: number;

  wave?: number;

  returnedResults?: number;

  promptResults?: number;

  reason?: string;

  durationMs?: number;
}

export interface WebSourceSelectionDiagnostics {
  mode: "instant" | "thinking";

  deadlineMs: number;

  perSourceLimit: number;

  mergedLimit?: number;

  deadlineExceeded: boolean;

  cancelled: boolean;

  stage?: WebSearchStage;

  waves?: number;

  query?: string;

  intent?: string;

  intentOrigin?: "explicit" | "model" | "heuristic";

  intentReason?: string;

  language?: string;

  requests?: number;

  cached?: number;

  newResults?: number;

  sources: WebSourceDiagnostic[];
}

export interface WebSourceRequestCount {
  requests: number;
  failed: number;
  cached: number;
}

export interface WebRequestTotals {
  searches: number;
  requests: number;
  failed: number;
  cached: number;
  uniqueUrls: number;
  bySource: Readonly<Record<string, WebSourceRequestCount>>;
}
