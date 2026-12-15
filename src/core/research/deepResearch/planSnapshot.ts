import { reportedHypotheses } from "./discovery";
import { MAX_RESEARCH_HYPOTHESES } from "./discoveryBounds";
import { isBranchExecutionState } from "./executionValidation";
import {
  MAX_FINDING_CITATION_TOKENS,
  MAX_PLAN_LIST_ITEMS,
  MAX_RESEARCH_BRANCHES,
  REPORT_REVIEW_LIMITS,
  RESEARCH_PRESET_LIMITS,
} from "./limits";
import { hasDependencyCycle, isResearchId, isRevision } from "./planValidation";
import { distinctCitedSources } from "./reportStats";
import { testsHypotheses } from "./researchStages";
import type {
  BranchExecution,
  ResearchBranch,
  ResearchPlanSnapshot,
  ResearchPreset,
  ResearchState,
  SnapshotBranch,
} from "./types";

const SHORT_TEXT = 200;
const TASK_TEXT = 300;

/** Summarizes an approved plan and its gather executions for display in history. */
export function buildResearchPlanSnapshot(state: ResearchState): ResearchPlanSnapshot | undefined {
  const { plan, discovery } = state;
  if (!plan?.approvedAt) return undefined;
  const executions = new Map(state.executions.map((execution) => [execution.branchId, execution]));
  const branches = plan.branches
    .slice(0, MAX_RESEARCH_BRANCHES)
    .map((branch) => snapshotBranch(branch, executions.get(branch.branchId)));
  const hypotheses = reportedHypotheses(discovery?.hypotheses ?? []);
  const reviewRounds = Math.max(
    state.reportReview?.rounds.length ?? 0,
    state.reportReview?.asked ?? 0,
  );
  return {
    revision: plan.revision,
    preset: plan.preset,
    reportOutline: plan.reportOutline
      .slice(0, MAX_PLAN_LIST_ITEMS)
      .map((text) => shorten(text, SHORT_TEXT)),
    branches,
    hypotheses: testsHypotheses(state)
      ? {
          cycles: Math.max(0, (discovery?.cycles.length ?? 0) - 1),
          total: hypotheses.length,
          supported: hypotheses.filter((item) => item.status === "supported").length,
          disconfirmed: hypotheses.filter((item) => item.status === "disconfirmed").length,
        }
      : null,
    ...(reviewRounds > 0 ? { reviewRounds } : {}),
  };
}

function snapshotBranch(
  branch: ResearchBranch,
  execution: BranchExecution | undefined,
): SnapshotBranch {
  return {
    branchId: branch.branchId,
    title: shorten(branch.title, SHORT_TEXT),
    task: shorten(branch.task, TASK_TEXT),
    expectedOutput: shorten(branch.expectedOutput, TASK_TEXT),
    priority: branch.priority,
    enabled: branch.enabled,
    ...(branch.origin ? { origin: branch.origin } : {}),
    ...(branch.origin && branch.reviewRound ? { round: branch.reviewRound } : {}),
    dependsOn: [...branch.dependsOn],
    handoffFrom: [...(branch.handoffFrom ?? [])],
    state: snapshotExecutionState(execution),
    partial: execution?.finding?.partial ?? false,
    reason:
      execution?.terminalReason == null ? null : shorten(execution.terminalReason, SHORT_TEXT),
    sources: distinctCitedSources(execution?.finding?.citationTokens ?? []),
  };
}

/** Preserves whether an unsuccessful item ran for the finished plan's result links. */
function snapshotExecutionState(execution: BranchExecution | undefined): SnapshotBranch["state"] {
  if (!execution) return "pending";
  const { state, attempts } = execution;
  if (state === "skipped" && attempts > 0) return "failed";
  if (state === "failed" && attempts === 0) return "skipped";
  return state;
}

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 2);
  const cut = last >= 0xd800 && last <= 0xdbff ? max - 2 : max - 1;
  return text.slice(0, cut) + "…";
}

/** Rebuilds a bounded snapshot from untrusted history, omitting it when its fields or graph are invalid. */
export function readResearchPlanSnapshot(value: unknown): ResearchPlanSnapshot | undefined {
  if (
    !isRecord(value) ||
    !isRevision(value.revision) ||
    !isPreset(value.preset) ||
    !Array.isArray(value.branches) ||
    value.branches.length > MAX_RESEARCH_BRANCHES
  ) {
    return undefined;
  }
  const outline = readList(value.reportOutline, MAX_PLAN_LIST_ITEMS, isShortText);
  const hypotheses = readHypotheses(value.hypotheses, value.preset);
  if (!outline || hypotheses === undefined) return undefined;
  const maxRound = REPORT_REVIEW_LIMITS[value.preset].rounds;
  const byId = new Map<string, SnapshotBranch>();
  for (const item of value.branches) {
    const branch = readSnapshotBranch(item, value.branches.length, maxRound);
    if (!branch || byId.has(branch.branchId)) return undefined;
    byId.set(branch.branchId, branch);
  }
  const branches = [...byId.values()];
  if (
    branches.some(
      (branch) =>
        branch.dependsOn.some((id) => !byId.has(id)) ||
        branch.handoffFrom.some((id) => !branch.dependsOn.includes(id)),
    ) ||
    hasDependencyCycle(byId)
  ) {
    return undefined;
  }
  return {
    revision: value.revision,
    preset: value.preset,
    reportOutline: outline,
    branches,
    hypotheses,
    ...(isRound(value.reviewRounds, maxRound) ? { reviewRounds: value.reviewRounds } : {}),
  };
}

function isRound(value: unknown, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;
}

function readSnapshotBranch(
  value: unknown,
  branchCount: number,
  maxRound: number,
): SnapshotBranch | undefined {
  if (!isRecord(value)) return undefined;
  const dependsOn = readList(value.dependsOn, branchCount, isResearchId);
  const handoffFrom = readList(value.handoffFrom, branchCount, isResearchId);
  if (
    !dependsOn ||
    !handoffFrom ||
    !isResearchId(value.branchId) ||
    !isShortText(value.title) ||
    !isTaskText(value.task) ||
    !isTaskText(value.expectedOutput) ||
    (value.priority !== "required" && value.priority !== "optional") ||
    typeof value.enabled !== "boolean" ||
    !(value.origin === undefined || value.origin === "review") ||
    !isBranchExecutionState(value.state) ||
    typeof value.partial !== "boolean" ||
    !(value.reason === null || isShortText(value.reason)) ||
    !isRevision(value.sources) ||
    value.sources > MAX_FINDING_CITATION_TOKENS
  ) {
    return undefined;
  }
  return {
    branchId: value.branchId,
    title: value.title,
    task: value.task,
    expectedOutput: value.expectedOutput,
    priority: value.priority,
    enabled: value.enabled,
    ...(value.origin ? { origin: value.origin } : {}),
    ...(value.origin && isRound(value.round, maxRound) ? { round: value.round } : {}),
    dependsOn,
    handoffFrom,
    state: value.state,
    partial: value.partial,
    reason: value.reason,
    sources: value.sources,
  };
}

function readHypotheses(
  value: unknown,
  preset: ResearchPreset,
): ResearchPlanSnapshot["hypotheses"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { cycles, total, supported, disconfirmed } = value;
  if (
    !isRevision(cycles) ||
    cycles >= RESEARCH_PRESET_LIMITS[preset].researchCycles ||
    !isRevision(total) ||
    total > MAX_RESEARCH_HYPOTHESES ||
    !isRevision(supported) ||
    !isRevision(disconfirmed) ||
    supported + disconfirmed > total
  ) {
    return undefined;
  }
  return { cycles, total, supported, disconfirmed };
}

function readList<T>(
  value: unknown,
  max: number,
  isItem: (item: unknown) => item is T,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const items = [...(value as unknown[])];
  return items.every(isItem) ? items : undefined;
}

function isPreset(value: unknown): value is ResearchPreset {
  return typeof value === "string" && Object.hasOwn(RESEARCH_PRESET_LIMITS, value);
}

function isShortText(value: unknown): value is string {
  return typeof value === "string" && value.length <= SHORT_TEXT;
}

function isTaskText(value: unknown): value is string {
  return typeof value === "string" && value.length <= TASK_TEXT;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
