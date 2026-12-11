import type {
  SubAgentExecutionEvent,
  SubAgentExecutionRequest,
  SubAgentPriorContext,
} from "@application/ports/subAgent";
import {
  citedBracketLabels,
  type ImportedSubAgentEvidenceReference,
  type SubAgentRunSummary,
  type SubAgentSessionRecord,
} from "@core/research";
import type { SubAgentManagerParts } from "./managerParts";
import { committedOutcome } from "./resultState";

const MAX_CONTEXT_CHARS = 4_000;
const MAX_PRIOR_EVIDENCE = 20;
const EMPTY_CONTEXT: SubAgentPriorContext = {
  summary: null,
  previousResult: null,
  partialSummary: null,
  continuesPartial: false,
  priorEvidence: [],
  priorEvidenceItems: [],
};

/**
 * Builds the bounded execution request of a started run from host-owned limits only.
 * The task never selects limits; prior context is compacted before the runner starts.
 */
export function buildExecutionRequest(
  parts: SubAgentManagerParts,
  record: SubAgentSessionRecord,
  run: SubAgentRunSummary,
  signal: AbortSignal,
  observe: (event: SubAgentExecutionEvent) => void,
  onObservation: SubAgentExecutionRequest["onObservation"],
): SubAgentExecutionRequest {
  const options = parts.sessionOptions.get(record.session.subAgentSessionId);
  const grant = options?.grant;
  const activeFilePath = run.effectiveSourcePolicy.allowActiveFile
    ? grant?.capturedActiveFilePath
    : undefined;
  return {
    sessionId: record.session.subAgentSessionId,
    runId: run.subAgentRunId,
    origin: run.origin,
    attempt: run.attempt,
    task: run.command,
    sourcePolicy: run.effectiveSourcePolicy,
    ...(activeFilePath ? { activeFilePath } : {}),
    resources: options?.resources ?? [],
    limits: {
      maxRounds: grant?.limits.maxRounds ?? 0,
      maxResultChars: grant?.limits.maxResultChars ?? 0,
      maxSearches: options?.maxSearches ?? 0,
    },
    ...(grant?.callerMode === "deep-research" ? { reviewCitations: true } : {}),
    priorContext: priorContextOf(parts, record, run),
    signal,
    observe,
    onObservation,
  };
}

/**
 * Selects the prior context of a run by its lineage. A first run has none; a follow-up
 * gets the session summary, the previous committed answer and its evidence; a retry
 * drops the earlier answer, and a partial continuation adds the explicit partial summary.
 * Prior evidence texts are resolved later by the chat that owns the registry.
 */
function priorContextOf(
  parts: SubAgentManagerParts,
  record: SubAgentSessionRecord,
  run: SubAgentRunSummary,
): SubAgentPriorContext {
  const earlier = record.runs.slice(0, record.runs.indexOf(run));
  if (earlier.length === 0) return EMPTY_CONTEXT;
  const previous = [...earlier]
    .reverse()
    .map((candidate) => committedOutcome(parts, record, candidate))
    .find((outcome) => outcome !== undefined);
  const previousResult = run.retryOfRunId ? null : (previous?.answerText ?? null);
  const base: SubAgentPriorContext = {
    summary: bounded(record.session.contextSummary),
    previousResult: bounded(previousResult),
    partialSummary: null,
    continuesPartial: false,
    ...(previous
      ? { priorImport: { importId: previous.importId, runId: previous.run.subAgentRunId } }
      : {}),
    priorEvidence: preferredPriorEvidence(previous?.evidence ?? [], previousResult),
    priorEvidenceItems: [],
  };
  if (!run.continuedFromRunId) return base;
  const partial = earlier.find((candidate) => candidate.subAgentRunId === run.continuedFromRunId);
  return {
    ...base,
    partialSummary: bounded(partial?.resultSummary ?? null),
    continuesPartial: true,
  };
}

export function preferredPriorEvidence(
  references: readonly ImportedSubAgentEvidenceReference[],
  previousResult: string | null,
): ImportedSubAgentEvidenceReference[] {
  const labels = citedBracketLabels(bounded(previousResult) ?? "");
  const candidates = references.filter(
    (reference) => typeof reference?.conversationEvidenceId === "string",
  );
  const cited = (reference: ImportedSubAgentEvidenceReference): boolean =>
    labels.has(reference.conversationEvidenceId);
  const preferred = candidates.filter(cited);
  if (preferred.length >= MAX_PRIOR_EVIDENCE) return preferred.slice(0, MAX_PRIOR_EVIDENCE);
  const remaining = candidates.filter((reference) => !cited(reference));
  return [...preferred, ...remaining.slice(preferred.length - MAX_PRIOR_EVIDENCE)];
}

function bounded(text: string | null): string | null {
  return text === null ? null : text.slice(0, MAX_CONTEXT_CHARS);
}
