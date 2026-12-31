import type { ResearchSearchMode } from "@core/research";
import {
  MAX_RESEARCH_QUESTION_CHARS,
  MAX_RESEARCH_TEXT_CHARS,
  deepResearchRejected,
  decisionMismatch,
  isRetiredClosure,
  parsePlanDecisionPayload,
  parseStalePlanPayload,
  presetFitsBudget,
  type ResearchBudgetState,
  type ResearchPreset,
  type ResearchSectionView,
  type ResearchSourceScope,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { stale } from "./strategyHelpers";

export interface ResearchSources {
  toolCalls: boolean;
  index: boolean;
  web: boolean;
  mcp: boolean;
}

export type ResearchRunScope = ResearchSourceScope | "mcpOnly";

/** Reads the active research or rejects a turn that cannot use the saved section. */
export function readActiveResearch(view: ResearchSectionView): ResearchState | null {
  if (view.status === "unreadable") {
    throw deepResearchRejected(
      "research-state-unreadable",
      `The saved research state of this chat is unreadable: ${view.reason}`,
    );
  }
  return view.active;
}

/** Checks an explicit replacement before the chat creates a run. */
export function checkPlanReplacementAdmission(
  input: ResearchTurnInput | undefined,
  text: string,
  view: ResearchSectionView,
): void {
  if (input?.type !== "decision") return;
  const { decision } = input;
  const action = (decision.payload as { action?: unknown } | null)?.action;
  if (action !== "regenerate" && action !== "replan") return;

  const active = readActiveResearch(view);
  checkTurnText(input, text);
  if (!active || decisionMismatch(active, decision)) throw stale();
  const payload =
    action === "regenerate"
      ? parsePlanDecisionPayload(decision.payload)
      : parseStalePlanPayload(decision.payload);
  const pendingKind = action === "regenerate" ? "plan" : "stale-plan";
  if (!active.plan || active.pending?.kind !== pendingKind || payload?.action !== action) {
    throw deepResearchRejected("research-invalid-decision", "The decision is malformed.");
  }
  checkReplanBudget(active.budget, payload.preset ?? active.plan.preset);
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

/**
 * Checks tool calling and a readable source before any model contact and returns the scope. A
 * chat with no built-in source but an offered MCP tool runs in the in-memory scope mcpOnly.
 */
export function preflightScope(
  searchMode: ResearchSearchMode,
  sources: ResearchSources,
): ResearchRunScope {
  if (!sources.toolCalls) {
    throw deepResearchRejected(
      "research-preflight",
      "Deep Research needs a model with tool calling.",
    );
  }
  const scope = readableScope(searchMode, sources);
  if (scope) return scope;
  if (sources.mcp) return "mcpOnly";
  throw deepResearchRejected(
    "research-preflight",
    "Deep Research needs a readable source for this chat's search mode.",
  );
}

/** Gives the planner the scope of a run, which sees mcpOnly as the widest built-in scope. */
export function plannerScope(scope: ResearchRunScope): ResearchSourceScope {
  return scope === "mcpOnly" ? "indexAndWeb" : scope;
}

/** Returns the scope the preflight would grant, or null where it would refuse the turn. */
export function readableScope(
  searchMode: ResearchSearchMode,
  sources: ResearchSources,
): ResearchSourceScope | null {
  if (!sources.toolCalls) return null;
  const index = sources.index && (searchMode === "indexOnly" || searchMode === "indexAndWeb");
  const web = sources.web && (searchMode === "webOnly" || searchMode === "indexAndWeb");
  if (index && web) return "indexAndWeb";
  if (index) return "indexOnly";
  return web ? "webOnly" : null;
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
  return budget?.closed && !isRetiredClosure(budget.closed)
    ? "The research budget is closed, so a new plan could not run; continue or cancel instead."
    : "The research has spent more than this depth allows; continue or cancel instead.";
}

/** Rejects a start question, a plan instruction or a clarification reply over its stored bound, before any commit. */
export function checkTurnText(turn: ResearchTurnInput, text: string): void {
  const payload =
    turn.type === "decision"
      ? (turn.decision.payload as { action?: unknown; instruction?: unknown; text?: unknown })
      : null;
  const reply =
    payload?.action !== "observe" && typeof payload?.text === "string" ? payload.text : null;
  const instruction = turn.type === "rewrite" ? turn.instruction : payload?.instruction;
  if (turn.type === "start" && text.length > MAX_RESEARCH_QUESTION_CHARS) {
    throw tooLong("question", MAX_RESEARCH_QUESTION_CHARS);
  }
  const refusal =
    typeof instruction === "string" ? planInstructionLengthRefusal(instruction) : null;
  if (refusal) throw refusal;
  if (reply !== null && reply.length > MAX_RESEARCH_TEXT_CHARS) {
    throw tooLong("clarification reply", MAX_RESEARCH_TEXT_CHARS);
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
