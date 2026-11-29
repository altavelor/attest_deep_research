import type { ResearchAnswer } from "@core/answer";
import type { AnswerDiagnostics } from "@core/diagnostics";
import { buildAnswerDiagnostics } from "../strategies/answerDiagnostics";

/**
 * Measures the final Deep Research answer text the way a Thinking answer is measured: its citation
 * labels are the answer's own citation ids and no prompt sources are expected. Unknown and
 * unverified citation lists stay empty because Deep Research checks its claims in the report.
 */
export function deepResearchAnswerDiagnostics(
  answer: ResearchAnswer,
  verificationRan: boolean,
): AnswerDiagnostics {
  return buildAnswerDiagnostics({
    answerText: answer.answer,
    promptSourceIds: [],
    citationLabels: answer.citations.map((citation) => citation.id),
    collapsedOccurrences: 0,
    collapsedByLabel: {},
    verificationRan,
    unknownCitationIds: [],
    unverifiedCitations: [],
    citationOccurrences: [],
  });
}
