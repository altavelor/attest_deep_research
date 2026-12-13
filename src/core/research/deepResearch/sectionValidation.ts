import {
  DEEP_RESEARCH_SCHEMA,
  MAX_HISTORY_QUESTION_CHARS,
  MAX_RESEARCH_HISTORY,
  MAX_RESEARCH_QUESTION_CHARS,
  MAX_RESEARCH_TEXT_CHARS,
  isTerminalResearchPhase,
} from "./limits";
import { isResearchId, isRevision, validatePlan } from "./planValidation";
import {
  executionConsistent,
  readBudget,
  readExecutions,
  readReportSummary,
  readSessionByBranch,
  reportSummary,
} from "./executionValidation";
import { readBrief, readVerification } from "./briefValidation";
import { normalizeResearchLanguage } from "./researchLanguage";
import { readDiscovery } from "./discoveryValidation";
import { buildResearchPlanSnapshot, readResearchPlanSnapshot } from "./planSnapshot";
import { readBranch } from "./branchValidation";
import { readPlanReview, reviewDecisionConsistent } from "./planReviewValidation";
import { readReportReview, reportDecisionConsistent } from "./reportReviewValidation";
import { MAX_REASON_CHARS } from "./rejection";
import type {
  DeepResearchSection,
  PendingDecision,
  ResearchBranch,
  ResearchBrief,
  ResearchDiscovery,
  ResearchHistoryEntry,
  ResearchLimits,
  ResearchPhase,
  ResearchPlan,
  ResearchPreset,
  ResearchRuleResult,
  ResearchState,
} from "./types";

const PHASES: readonly ResearchPhase[] = [
  "planning",
  "awaiting-approval",
  "gathering",
  "verifying",
  "synthesizing",
  "awaiting-clarification",
  "discovering",
  "awaiting-observation",
  "reviewing",
  "completed",
  "failed",
  "cancelled",
];
const EXECUTING: readonly ResearchPhase[] = [
  "gathering",
  "verifying",
  "synthesizing",
  "discovering",
  "reviewing",
];
const REQUIRED_DECISION: Partial<Record<ResearchPhase, PendingDecision["kind"]>> = {
  "awaiting-approval": "plan",
  "awaiting-clarification": "clarification",
  "awaiting-observation": "observation",
};
const APPROVED_PHASES: readonly ResearchPhase[] = [...EXECUTING, "awaiting-observation"];
const DECISION_KINDS: readonly PendingDecision["kind"][] = [
  "plan",
  "clarification",
  "observation",
  "stale-plan",
  "plan-review",
  "report-review",
];
const EXECUTION_DECISION_PHASES: Partial<
  Record<PendingDecision["kind"], readonly ResearchPhase[]>
> = {
  "stale-plan": EXECUTING,
  "plan-review": ["gathering"],
  "report-review": ["reviewing"],
};
const PRESETS: readonly ResearchPreset[] = ["conservative", "balanced", "thorough"];
const MAX_QUESTION = MAX_RESEARCH_QUESTION_CHARS;
const MAX_TEXT = MAX_RESEARCH_TEXT_CHARS;
const MAX_TIMESTAMP = 40;

/**
 * Validates a stored Deep Research section and rebuilds it from its validated fields only. Any
 * unknown schema, malformed field, invalid plan or inconsistent phase and decision makes the
 * section unreadable. A malformed history plan snapshot is omitted from its entry.
 */
export function validateResearchSection(value: unknown): ResearchRuleResult<DeepResearchSection> {
  if (!isRecord(value) || value.schema !== DEEP_RESEARCH_SCHEMA) {
    return { ok: false, message: "The research state has an unknown schema." };
  }
  const active = value.active === null ? null : readState(value.active);
  if (active === undefined) {
    return { ok: false, message: "The active research state is malformed." };
  }
  const history =
    Array.isArray(value.history) && value.history.length <= MAX_RESEARCH_HISTORY
      ? value.history.map(readHistoryEntry)
      : null;
  if (!history || history.includes(null)) {
    return { ok: false, message: "The research history is malformed." };
  }
  return {
    ok: true,
    value: {
      schema: DEEP_RESEARCH_SCHEMA,
      active,
      history: history as ResearchHistoryEntry[],
    },
  };
}

/** Builds the section that follows a committed state; a finished research moves into history. */
export function nextResearchSection(
  section: DeepResearchSection | null,
  next: ResearchState,
): DeepResearchSection {
  const history = section?.history ?? [];
  if (!isTerminalResearchPhase(next.phase)) {
    return { schema: DEEP_RESEARCH_SCHEMA, active: next, history };
  }
  const plan = buildResearchPlanSnapshot(next);
  const entry: ResearchHistoryEntry = {
    researchId: next.researchId,
    question: next.question.slice(0, MAX_HISTORY_QUESTION_CHARS),
    phase: next.phase,
    terminalReason: next.terminalReason,
    createdAt: next.createdAt,
    updatedAt: next.updatedAt,
    report: reportSummary(next.report),
    ...(plan ? { plan } : {}),
  };
  return {
    schema: DEEP_RESEARCH_SCHEMA,
    active: null,
    history: [entry, ...history].slice(0, MAX_RESEARCH_HISTORY),
  };
}

function readState(value: unknown): ResearchState | undefined {
  if (!isRecord(value)) return undefined;
  const phase = value.phase as ResearchPhase;
  const pending = value.pending === null ? null : readPending(value.pending);
  const plan = value.plan === null ? null : readPlan(value.plan);
  const budget = readBudget(value.budget);
  const executions = readExecutions(value.executions);
  const sessionByBranch = readSessionByBranch(value.sessionByBranch);
  const brief = readBrief(value.brief);
  const review = plan === undefined ? undefined : readPlanReview(value.review, plan);
  const reportReview = plan === undefined ? undefined : readReportReview(value.reportReview, plan);
  const discovery =
    plan === undefined || executions === undefined
      ? undefined
      : readDiscovery(value.discovery, plan, executions);
  const verification =
    plan === undefined || executions === undefined || discovery === undefined
      ? undefined
      : readVerification(value.verification, plan, [
          ...executions,
          ...(discovery?.executions ?? []),
        ]);
  const language =
    value.language === undefined ? undefined : normalizeResearchLanguage(value.language);
  const extraWorks = [...(verification?.followUps ?? []), ...(discovery?.executions ?? [])];
  if (
    value.schema !== DEEP_RESEARCH_SCHEMA ||
    !isResearchId(value.researchId) ||
    language === null ||
    (language !== undefined && language !== value.language) ||
    !isRevision(value.revision) ||
    !isText(value.question, MAX_QUESTION) ||
    !PHASES.includes(phase) ||
    isTerminalResearchPhase(phase) ||
    pending === undefined ||
    plan === undefined ||
    !(value.terminalReason === null || isText(value.terminalReason, MAX_TEXT)) ||
    !(value.reportFailure === undefined || isText(value.reportFailure, MAX_REASON_CHARS)) ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.updatedAt) ||
    !consistent(phase, pending, plan) ||
    brief === undefined ||
    review === undefined ||
    !reviewDecisionConsistent(pending, review) ||
    reportReview === undefined ||
    (phase === "reviewing") !== (reportReview !== null) ||
    !reportDecisionConsistent(pending, reportReview) ||
    verification === undefined ||
    discovery === undefined ||
    !discoveryPhaseConsistent(phase, pending, discovery) ||
    new Set(extraWorks.map((execution) => execution.workId)).size !== extraWorks.length ||
    !briefConsistent(phase, brief, plan) ||
    budget === undefined ||
    executions === undefined ||
    sessionByBranch === undefined ||
    !executionConsistent(
      plan,
      executions,
      sessionByBranch,
      budget,
      value.report,
      verification?.followUps ?? [],
      discovery?.executions ?? [],
    )
  ) {
    return undefined;
  }
  return {
    schema: DEEP_RESEARCH_SCHEMA,
    researchId: value.researchId,
    revision: value.revision,
    question: value.question,
    phase,
    pending,
    plan,
    terminalReason: value.terminalReason as string | null,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    budget,
    executions,
    sessionByBranch,
    report: null,
    brief,
    verification,
    discovery,
    ...(language ? { language } : {}),
    ...(review ? { review } : {}),
    ...(reportReview ? { reportReview } : {}),
    ...(value.reportFailure !== undefined ? { reportFailure: value.reportFailure as string } : {}),
  };
}

function discoveryPhaseConsistent(
  phase: ResearchPhase,
  pending: PendingDecision | null,
  discovery: ResearchDiscovery | null,
): boolean {
  if (phase === "discovering") return discovery !== null;
  if (phase !== "awaiting-observation") return true;
  return (
    discovery?.tests.some(
      (test) =>
        test.testId === pending?.subjectId &&
        test.status === "awaiting-input" &&
        test.hypothesisRevision === pending.artifactRevision,
    ) === true
  );
}

function briefConsistent(
  phase: ResearchPhase,
  brief: ResearchBrief | null,
  plan: ResearchPlan | null,
): boolean {
  if (phase !== "awaiting-clarification") return true;
  return (
    plan === null &&
    brief !== null &&
    brief.questions.length > 0 &&
    Object.keys(brief.answers).length === 0
  );
}

function consistent(
  phase: ResearchPhase,
  pending: PendingDecision | null,
  plan: ResearchPlan | null,
): boolean {
  const required = REQUIRED_DECISION[phase];
  if (required !== undefined && pending?.kind !== required) return false;
  if (required === undefined && pending !== null) {
    if (!EXECUTION_DECISION_PHASES[pending.kind]?.includes(phase)) return false;
  }
  if (pending && (pending.kind === "plan" || EXECUTION_DECISION_PHASES[pending.kind])) {
    if (!plan || pending.artifactRevision !== plan.revision) return false;
  }
  if (pending?.kind === "plan" && plan?.approvedAt !== null) return false;
  if (APPROVED_PHASES.includes(phase) && !plan?.approvedAt) return false;
  return true;
}

function readPending(value: unknown): PendingDecision | undefined {
  if (
    !isRecord(value) ||
    !isResearchId(value.decisionId) ||
    !DECISION_KINDS.includes(value.kind as PendingDecision["kind"]) ||
    !isRevision(value.artifactRevision) ||
    !(value.subjectId === undefined || isResearchId(value.subjectId)) ||
    (value.kind === "observation") !== (value.subjectId !== undefined)
  ) {
    return undefined;
  }
  return {
    decisionId: value.decisionId,
    kind: value.kind as PendingDecision["kind"],
    artifactRevision: value.artifactRevision,
    ...(value.subjectId !== undefined ? { subjectId: value.subjectId } : {}),
  };
}

function readPlan(value: unknown): ResearchPlan | undefined {
  if (!isRecord(value) || !isRecord(value.limits)) return undefined;
  const branches = Array.isArray(value.branches) ? value.branches.map(readBranch) : null;
  const preset = value.preset as ResearchPreset;
  if (
    !isResearchId(value.planId) ||
    !isRevision(value.revision) ||
    !isTextList(value.objectives) ||
    !isTextList(value.reportOutline) ||
    !isTextList(value.knownOmissions) ||
    !branches ||
    branches.includes(undefined) ||
    !PRESETS.includes(preset) ||
    !Object.values(value.limits).every(isRevision) ||
    !isRevision(value.generationsUsed) ||
    !(value.approvedAt === null || isTimestamp(value.approvedAt))
  ) {
    return undefined;
  }
  const plan: ResearchPlan = {
    planId: value.planId,
    revision: value.revision,
    objectives: [...value.objectives],
    reportOutline: [...value.reportOutline],
    branches: branches as ResearchBranch[],
    knownOmissions: [...value.knownOmissions],
    preset,
    limits: { ...(value.limits as unknown as ResearchLimits) },
    generationsUsed: value.generationsUsed,
    approvedAt: value.approvedAt as string | null,
  };
  return validatePlan(plan) === null ? plan : undefined;
}

function readHistoryEntry(value: unknown): ResearchHistoryEntry | null {
  const report = isRecord(value) ? readReportSummary(value.report) : undefined;
  if (
    !isRecord(value) ||
    !isResearchId(value.researchId) ||
    !isText(value.question, MAX_QUESTION) ||
    !PHASES.includes(value.phase as ResearchPhase) ||
    !isTerminalResearchPhase(value.phase as ResearchPhase) ||
    !(value.terminalReason === null || isText(value.terminalReason, MAX_TEXT)) ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.updatedAt) ||
    report === undefined
  ) {
    return null;
  }
  const plan = readResearchPlanSnapshot(value.plan);
  return {
    report,
    ...(plan ? { plan } : {}),
    researchId: value.researchId,
    question: value.question,
    phase: value.phase as ResearchPhase,
    terminalReason: value.terminalReason as string | null,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function isTimestamp(value: unknown): value is string {
  return isText(value, MAX_TIMESTAMP) && !Number.isNaN(Date.parse(value));
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => isText(entry, MAX_TEXT));
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
