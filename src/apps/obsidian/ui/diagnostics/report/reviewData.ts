import {
  MAX_REVIEW_DIAGNOSTIC_ROUNDS,
  REVIEW_CALL_OUTCOMES,
  type ReviewCallDiagnostic,
  type ReviewCallOutcome,
  type ReviewDiagnostics,
  type ReviewRoundDiagnostic,
} from "@core/diagnosticsReview";
import {
  MAX_DIAGNOSTIC_ENTRIES,
  MAX_REPORT_REMARKS,
  boundDiagnosticText,
} from "@core/research/deepResearch";
import { Rec, countOf, recordOf, recordsOf, textOf } from "./rowReaders";

function integerOf(value: unknown): number | undefined {
  return Number.isInteger(value) ? countOf(value) : undefined;
}

const REVIEW_CALL_KINDS = ["review", "revision", "consistency"] as const;

type Remark = ReviewRoundDiagnostic["remarks"][number];

/** Returns the stored review block as new objects with every list cut to what the writer keeps and every malformed entry dropped, or undefined when the block is not valid. */
export function reviewOf(value: unknown): ReviewDiagnostics | undefined {
  const review = recordOf(value);
  const draftChars = integerOf(review?.draftChars);
  if (!review || draftChars === undefined || typeof review.done !== "boolean") return undefined;
  return {
    draftChars,
    done: review.done,
    rounds: recordsOf(review.rounds)
      .slice(0, MAX_REVIEW_DIAGNOSTIC_ROUNDS)
      .flatMap((round) => roundOf(round) ?? []),
    calls: recordsOf(review.calls)
      .slice(0, MAX_DIAGNOSTIC_ENTRIES)
      .flatMap((call) => callOf(call) ?? []),
  };
}

function roundOf(round: Rec): ReviewRoundDiagnostic | undefined {
  const number = integerOf(round.round);
  if (number === undefined || typeof round.revised !== "boolean") return undefined;
  if (typeof round.declined !== "boolean") return undefined;
  return {
    round: number,
    revised: round.revised,
    declined: round.declined,
    branches: textsOf(round.branches),
    remarks: recordsOf(round.remarks)
      .slice(0, MAX_REPORT_REMARKS)
      .flatMap((remark) => remarkOf(remark) ?? []),
  };
}

function remarkOf(remark: Rec): Remark | undefined {
  const section = integerOf(remark.section);
  const problem = textOf(remark.problem);
  const { needs, quoted } = remark;
  if (section === undefined || problem === undefined || typeof quoted !== "boolean") {
    return undefined;
  }
  if (needs !== "rewrite" && needs !== "research") return undefined;
  return { section, needs, problem: boundDiagnosticText(problem), quoted };
}

function callOf(call: Rec): ReviewCallDiagnostic | undefined {
  const round = integerOf(call.round);
  const inputChars = integerOf(call.inputChars);
  const outputChars = integerOf(call.outputChars);
  const { kind } = call;
  if (round === undefined || inputChars === undefined || outputChars === undefined) {
    return undefined;
  }
  if (!isKind(kind) || !isOutcome(call.outcome)) return undefined;
  const sections = Array.isArray(call.sections)
    ? call.sections.slice(0, MAX_DIAGNOSTIC_ENTRIES).flatMap((section) => integerOf(section) ?? [])
    : undefined;
  return {
    kind,
    round,
    outcome: call.outcome,
    inputChars,
    outputChars,
    ...(sections ? { sections } : {}),
  };
}

function isKind(value: unknown): value is ReviewCallDiagnostic["kind"] {
  return REVIEW_CALL_KINDS.some((kind) => kind === value);
}

function isOutcome(value: unknown): value is ReviewCallOutcome {
  return REVIEW_CALL_OUTCOMES.some((outcome) => outcome === value);
}

function textsOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .slice(0, MAX_DIAGNOSTIC_ENTRIES)
    .flatMap((entry) => (typeof entry === "string" ? boundDiagnosticText(entry) : []));
}
