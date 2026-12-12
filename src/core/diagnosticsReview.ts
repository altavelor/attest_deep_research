export const MAX_REVIEW_DIAGNOSTIC_ROUNDS = 4;

export type ReviewFailure = "cut" | "no-section" | "structure" | "open-fence" | "too-long";

export const REVIEW_CALL_OUTCOMES = [
  "ok",
  "no-remarks",
  "failed",
  "unreadable",
  "cut",
  "no-round",
  "empty-report",
  "no-section",
  "structure",
  "open-fence",
  "too-long",
] as const;

export type ReviewCallOutcome = (typeof REVIEW_CALL_OUTCOMES)[number];

export interface ReviewCallDiagnostic {
  kind: "review" | "revision" | "consistency";
  round: number;
  outcome: ReviewCallOutcome;
  inputChars: number;
  outputChars: number;
  sections?: number[];
}

export interface ReviewRoundDiagnostic {
  round: number;
  revised: boolean;
  declined: boolean;
  branches: string[];
  remarks: { section: number; needs: "rewrite" | "research"; problem: string; quoted: boolean }[];
}

export interface ReviewDiagnostics {
  draftChars: number;
  done: boolean;
  rounds: ReviewRoundDiagnostic[];
  calls: ReviewCallDiagnostic[];
}
