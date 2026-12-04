import type { SubAgentExecutionResult } from "@application/ports/subAgent";
import {
  capRedactedText,
  MAX_TALLY_REASON_CHARS,
  redactSubAgentJson,
  type SubAgentRedactor,
} from "@core/research";

/**
 * Redacts the child result's answer, evidence and web source failures. The import uses this form
 * throughout so a replay of the same raw result gives the same import id.
 */
export function redactExecutionResult(
  result: SubAgentExecutionResult,
  redact: SubAgentRedactor,
): SubAgentExecutionResult {
  const { usage } = result;
  const webSources = usage.webSources?.map((tally) =>
    tally.lastFailure === undefined
      ? tally
      : {
          ...tally,
          lastFailure: capRedactedText(redact(tally.lastFailure), MAX_TALLY_REASON_CHARS).text,
        },
  );
  return {
    ...result,
    ...(webSources ? { usage: { ...usage, webSources } } : {}),
    answerText: redact(result.answerText),
    evidence: result.evidence.map((value) => redactSubAgentJson(value, redact)),
  };
}
