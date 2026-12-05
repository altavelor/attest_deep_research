import type {
  ChatMessage,
  ModelRoundDelta,
  ModelRoundProvider,
  ModelRoundRequest,
} from "@core/agent";
import type { RetrievedChunk } from "@core/model";
import type { ResearchEvidenceSnapshot } from "@application/sources";
import { MAX_DELIVERY_ANSWER_CHARS } from "@application/research/subAgentResults";
import type {
  ThinkingFallbackReason,
  ThinkingResearchFailure,
  ThinkingResearchResult,
  ThinkingResearchSuccess,
} from "../ThinkingResearchRunner";
import type { ThinkingRoundHooks } from "../subAgentRoundHooks";
import { dedupeEvidence } from "./citations";
import {
  forcedAnswerEvidenceMessage,
  synthesizeForcedAnswer,
  unusableAnswerText,
} from "../forcedAnswerSynthesis";
import {
  FORCED_ANSWER_EVIDENCE_CHARS,
  forcedAnswerExcerpts,
} from "../sub-agent/forcedAnswerExcerpts";

export interface CleanAnswerInput {
  result: ThinkingResearchResult;
  requiredTools: readonly string[];
  messages: readonly ChatMessage[];
  evidence: { snapshot(): ResearchEvidenceSnapshot };
  explicitEvidence: readonly RetrievedChunk[];
  registryEvidence: readonly RetrievedChunk[];
  roundHooks?: ThinkingRoundHooks;
  modelRound: ModelRoundProvider;
  model: string;
  temperature?: number;
  maxTokens?: number;
  reasoning?: ModelRoundRequest["reasoning"];
  signal?: AbortSignal;
  onDelta(delta: ModelRoundDelta, round: number): void;
  onRoundClassified(round: number, classification: "intermediate" | "final"): void;
}

type RunStats = Omit<ThinkingResearchFailure, "ok" | "reason">;

const RECOVERABLE_FAILURES: ReadonlySet<ThinkingFallbackReason> = new Set([
  "model-round-limit-exceeded",
  "provider-error",
  "context-limit-exceeded",
]);

const MIN_EVIDENCE_CHARS = 10_000;

/**
 * Tells whether a finished Thinking run needs an answer from a clean context: it made a round,
 * satisfied every required tool, and either failed for lack of rounds, a provider error or a
 * context limit, or ended with an unusable forced final round.
 */
export function needsCleanAnswer(
  result: ThinkingResearchResult,
  requiredTools: readonly string[],
): boolean {
  if (result.rounds < 1) return false;
  if (!requiredTools.every((tool) => result.satisfiedTools.includes(tool))) return false;
  return result.ok
    ? result.finalRoundForced === true && unusableAnswerText(result.answerText)
    : RECOVERABLE_FAILURES.has(result.reason);
}

/**
 * Replaces a failed or unusable Thinking run by an answer written in a new tool-less request
 * over the initial messages, the child results and excerpts of all gathered evidence. Running
 * children are awaited first; the original result stands when nothing was gathered, the
 * request yields no text or the recovery fails, and a stop during it ends the run as cancelled.
 */
export async function answerFromCleanContext(
  input: CleanAnswerInput,
): Promise<ThinkingResearchResult> {
  const { result } = input;
  if (!needsCleanAnswer(result, input.requiredTools)) return result;
  try {
    const childResults = selectChildResults(
      input.roundHooks
        ? await collectChildResults(result.deliveredResults, input.roundHooks, input.signal)
        : result.deliveredResults,
    );
    const current = input.evidence.snapshot();
    const snapshot = {
      ...current,
      evidence: dedupeEvidence([
        ...input.explicitEvidence,
        ...current.evidence,
        ...input.registryEvidence,
      ]),
    };
    if (snapshot.evidence.length === 0 && childResults.length === 0) return result;
    const childChars = childResults.reduce((total, text) => total + text.length, 0);
    const evidenceChars = Math.max(
      MIN_EVIDENCE_CHARS,
      Math.min(FORCED_ANSWER_EVIDENCE_CHARS, result.maxResultChars - childChars),
    );
    if (!result.ok) input.onRoundClassified(result.rounds, "intermediate");
    const round = result.rounds + 1;
    const answer = await synthesizeForcedAnswer({
      modelRound: input.modelRound,
      model: input.model,
      messages: [
        ...input.messages,
        ...childResults.map((content): ChatMessage => ({ role: "user", content })),
        forcedAnswerEvidenceMessage(forcedAnswerExcerpts(snapshot, evidenceChars)),
      ],
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      reasoning: input.reasoning,
      signal: input.signal,
      onDelta: (delta) =>
        input.onDelta(
          delta.type === "reasoningSummary" && delta.segmentId
            ? { ...delta, segmentId: `round-${round}-${delta.segmentId}` }
            : delta,
          round,
        ),
    });
    const answered = !unusableAnswerText(answer.text);
    input.onRoundClassified(round, answered ? "final" : "intermediate");
    return answered ? cleanSuccess(result, answer.text) : result;
  } catch {
    return input.signal?.aborted ? { ...runStats(result), ok: false, reason: "cancelled" } : result;
  }
}

/** Takes child results at the finalize barrier until no running child is left to wait for. */
async function collectChildResults(
  delivered: readonly string[],
  hooks: ThinkingRoundHooks,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const results = [...delivered];
  for (;;) {
    const delivery = await hooks.beforeModelRound();
    if (delivery) results.push(delivery);
    hooks.afterRoundAccepted();
    if ((await hooks.beforeFinalize(signal)) === "ready") return results;
  }
}

/**
 * Keeps the newest child result, cut at the delivery limit, then earlier distinct results
 * newest first while the total stays within that limit, in delivery order.
 */
function selectChildResults(results: readonly string[]): string[] {
  const distinct = [...new Set(results)];
  const newest = distinct.pop();
  if (newest === undefined) return [];
  const selected = [newest.slice(0, MAX_DELIVERY_ANSWER_CHARS)];
  let total = selected[0].length;
  for (const earlier of distinct.reverse()) {
    if (total + earlier.length > MAX_DELIVERY_ANSWER_CHARS) break;
    selected.unshift(earlier);
    total += earlier.length;
  }
  return selected;
}

function cleanSuccess(result: ThinkingResearchResult, answerText: string): ThinkingResearchSuccess {
  return { ...runStats(result), ok: true, answerText, finalAnswerSource: "clean-synthesis" };
}

function runStats(result: ThinkingResearchResult): RunStats {
  if (result.ok) {
    const {
      ok: _ok,
      answerText: _answerText,
      finalRoundForced: _forced,
      finalAnswerSource: _source,
      ...stats
    } = result;
    return stats;
  }
  const { ok: _ok, reason: _reason, ...stats } = result;
  return stats;
}
