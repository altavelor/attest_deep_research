export const MAX_TRACED_WEB_SEARCHES = 20;
export const MAX_TRACED_WEB_SOURCES = 40;

export type WebSourceOutcome =
  | "queried"
  | "excluded"
  | "intent-filtered"
  | "health-skipped"
  | "deadline-exceeded"
  | "cancelled"
  | "failed";

export interface WebSourceDiagnostic {
  sourceId: string;
  label: string;
  activation: "off" | "auto" | "always";
  outcome: WebSourceOutcome;

  queryOrder?: number;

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

  query?: string;

  intent?: string;

  intentOrigin?: "explicit" | "model" | "heuristic";

  intentReason?: string;

  language?: string;

  sources: WebSourceDiagnostic[];
}
