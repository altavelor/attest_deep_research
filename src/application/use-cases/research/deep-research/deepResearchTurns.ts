import type { ResearchSearchMode } from "@core/research";
import {
  MAX_RESEARCH_QUESTION_CHARS,
  MAX_RESEARCH_TEXT_CHARS,
  deepResearchRejected,
  presetFitsBudget,
  type ResearchBudgetState,
  type ResearchPreset,
  type ResearchSourceScope,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";

export interface ResearchSources {
  toolCalls: boolean;
  index: boolean;
  web: boolean;
}

/**
 * Resolves the turn a Deep Research message stands for. Explicit input wins; plain text starts a
 * research when none is active, is the regeneration instruction of a pending plan decision and the
 * free-text answer of a pending clarification or observation.
 */
export function resolveResearchTurn(
  input: ResearchTurnInput | undefined,
  active: ResearchState | null,
  text: string,
): ResearchTurnInput {
  if (input && (input.type !== "start" || active === null)) return input;
  if (active === null) return { type: "start" };
  if (!input && active.pending?.kind === "plan") {
    return {
      type: "decision",
      decision: {
        researchId: active.researchId,
        decisionId: active.pending.decisionId,
        expectedRevision: active.revision,
        payload: { action: "regenerate", instruction: text },
      },
    };
  }
  if (!input && active.pending?.kind === "clarification") {
    return {
      type: "decision",
      decision: {
        researchId: active.researchId,
        decisionId: active.pending.decisionId,
        expectedRevision: active.revision,
        payload: { action: "reply", text },
      },
    };
  }
  if (!input && active.pending?.kind === "observation") {
    return {
      type: "decision",
      decision: {
        researchId: active.researchId,
        decisionId: active.pending.decisionId,
        expectedRevision: active.revision,
        payload: { action: "observe", text },
      },
    };
  }
  throw deepResearchRejected(
    "research-active",
    "A research is already in progress in this chat; continue or cancel it first.",
  );
}

/**
 * Tells whether a turn abandons a research left in planning by a dead turn. A chat runs one turn
 * at a time, so planning found at turn start is never live; a start or plain message replaces it.
 */
export function abandonsPlanning(
  input: ResearchTurnInput | undefined,
  active: ResearchState | null,
): boolean {
  return active?.phase === "planning" && (input === undefined || input.type === "start");
}

/** Checks tool calling and a readable source before any model contact and returns the scope. */
export function preflightScope(
  searchMode: ResearchSearchMode,
  sources: ResearchSources,
): ResearchSourceScope {
  if (!sources.toolCalls) {
    throw deepResearchRejected(
      "research-preflight",
      "Deep Research needs a model with tool calling.",
    );
  }
  const index = sources.index && (searchMode === "indexOnly" || searchMode === "indexAndWeb");
  const web = sources.web && (searchMode === "webOnly" || searchMode === "indexAndWeb");
  if (index && web) return "indexAndWeb";
  if (index) return "indexOnly";
  if (web) return "webOnly";
  throw deepResearchRejected(
    "research-preflight",
    "Deep Research needs a readable source for this chat's search mode.",
  );
}

/** Refuses a new plan of a preset that cannot carry the stored budget. */
export function checkReplanBudget(
  budget: ResearchBudgetState | null,
  preset: ResearchPreset,
): void {
  const reason = planReplacementBudgetRefusal(budget, preset);
  if (reason) throw deepResearchRejected("research-generation-limit", reason);
}

/** Explains why the spent budget rules out a replacement plan of the requested depth. */
export function planReplacementBudgetRefusal(
  budget: ResearchBudgetState | null,
  preset: ResearchPreset,
): string | null {
  if (presetFitsBudget(budget, preset)) return null;
  return budget?.closed
    ? "The research budget is closed, so a new plan could not run; continue or cancel instead."
    : "The research has spent more than this depth allows; continue or cancel instead.";
}

/** Rejects a start question, a plan instruction or a clarification reply over its stored bound, before any commit. */
export function checkTurnText(turn: ResearchTurnInput, text: string): void {
  const payload =
    turn.type === "decision"
      ? (turn.decision.payload as { action?: unknown; instruction?: unknown; text?: unknown })
      : null;
  const reply = typeof payload?.text === "string" ? payload.text : null;
  const instruction = payload?.instruction;
  if (turn.type === "start" && text.length > MAX_RESEARCH_QUESTION_CHARS) {
    throw tooLong("question", MAX_RESEARCH_QUESTION_CHARS);
  }
  const refusal =
    typeof instruction === "string" ? planInstructionLengthRefusal(instruction) : null;
  if (refusal) throw refusal;
  if (reply !== null && reply.length > MAX_RESEARCH_TEXT_CHARS) {
    const subject = payload?.action === "observe" ? "observation" : "clarification reply";
    throw tooLong(subject, MAX_RESEARCH_TEXT_CHARS);
  }
}

/** Checks the stored length bound for regeneration and replanning instructions. */
export function planInstructionLengthRefusal(instruction: string): Error | null {
  return instruction.length > MAX_RESEARCH_TEXT_CHARS
    ? tooLong("plan instruction", MAX_RESEARCH_TEXT_CHARS)
    : null;
}

function tooLong(subject: string, max: number): Error {
  return deepResearchRejected(
    "research-input-too-long",
    `The research ${subject} is too long; keep it under ${max.toLocaleString("en-US")} characters.`,
  );
}
