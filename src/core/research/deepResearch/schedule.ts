import { branchBriefText } from "./branchBrief";
import { label, type ResearchLabels } from "./reportLabels";
import type {
  BranchExecution,
  ResearchBranch,
  ResearchPlan,
  ResearchSourceScope,
  ResearchState,
  ResearchWork,
} from "./types";

export const SETTLED_STATES: readonly BranchExecution["state"][] = [
  "completed",
  "failed",
  "skipped",
  "blocked",
];
const UNCOMPLETED_STATES: readonly BranchExecution["state"][] = ["failed", "skipped", "blocked"];

/** Builds the pending gather executions of cycle one: one per enabled branch, in plan order. */
export function initialExecutions(plan: ResearchPlan): BranchExecution[] {
  return plan.branches
    .filter((branch) => branch.enabled)
    .map((branch) => ({
      workId: gatherWorkId(branch.branchId),
      branchId: branch.branchId,
      state: "pending",
      path: null,
      attempts: 0,
      finding: null,
      terminalReason: null,
    }));
}

/** Builds open gather work, applying any redactor to complete input fields before bounding the brief. */
export function openWorks(
  state: ResearchState,
  redactText?: (text: string) => string,
): ResearchWork[] {
  const branches = new Map(state.plan?.branches.map((branch) => [branch.branchId, branch]) ?? []);
  const question = redactText?.(state.question) ?? state.question;
  return state.executions
    .filter((execution) => !SETTLED_STATES.includes(execution.state))
    .flatMap((execution) => {
      const branch = branches.get(execution.branchId);
      if (!branch) return [];
      const briefBranch = redactText
        ? {
            ...branch,
            task: redactText(branch.task),
            objectives: branch.objectives.map((objective) => redactText(objective)),
            expectedOutput: redactText(branch.expectedOutput),
          }
        : branch;
      return [
        {
          workId: execution.workId,
          branchId: execution.branchId,
          cycle: 1,
          kind: "gather" as const,
          task: branchBriefText(briefBranch, question),
        },
      ];
    });
}

/** Returns executions with a running entry of a dead turn put back to pending. */
export function resumeExecutions(executions: readonly BranchExecution[]): BranchExecution[] {
  return executions.map((execution) =>
    execution.state === "running" ? { ...execution, state: "pending" } : execution,
  );
}

/**
 * Blocks every pending execution whose branch depends on a failed, skipped or blocked required
 * branch, or on a branch without an execution, repeating until no more dependants change. A
 * completed or optional dependency never blocks.
 */
export function blockDependants(
  executions: readonly BranchExecution[],
  plan: ResearchPlan,
  labels: ResearchLabels,
): BranchExecution[] {
  let current = [...executions];
  for (;;) {
    const stateOf = branchStates(current);
    let changed = false;
    current = current.map((execution) => {
      if (execution.state !== "pending") return execution;
      const blocker = branchOf(plan, execution.branchId)?.dependsOn.find((id) => {
        const state = stateOf.get(id);
        return (
          state === undefined || (UNCOMPLETED_STATES.includes(state) && !isGap(plan, id, state))
        );
      });
      if (blocker === undefined) return execution;
      changed = true;
      const title = branchOf(plan, blocker)?.title ?? blocker;
      return {
        ...execution,
        state: "blocked",
        terminalReason: label(labels, "dependsOnFailed", { title }),
      };
    });
    if (!changed) return current;
  }
}

/**
 * Picks the next ready pending execution: every dependency completed or an optional one that did
 * not complete, required branches before optional ones and plan order within a priority.
 */
export function nextReadyExecution(
  executions: readonly BranchExecution[],
  plan: ResearchPlan,
): BranchExecution | null {
  const stateOf = branchStates(executions);
  const ready = plan.branches
    .map((branch) => ({
      branch,
      execution: executions.find(
        (entry) => entry.branchId === branch.branchId && entry.state === "pending",
      ),
    }))
    .filter(
      (entry): entry is { branch: ResearchBranch; execution: BranchExecution } =>
        entry.execution !== undefined &&
        entry.branch.dependsOn.every((id) => {
          const state = stateOf.get(id);
          return state === "completed" || isGap(plan, id, state);
        }),
    );
  const required = ready.find((entry) => entry.branch.priority === "required");
  return (required ?? ready[0])?.execution ?? null;
}

/**
 * Returns how many branches a candidate branch must leave capacity for: the enabled required ones
 * whose gather work still waits for its first attempt. Such an owed branch, and a branch an owed one
 * depends on directly or indirectly, leaves none.
 */
export function owedFirstAttempts(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  candidateId: string,
): number {
  const untried = new Set(
    executions
      .filter((execution) => execution.state === "pending" && execution.attempts === 0)
      .map((execution) => execution.workId),
  );
  const owed = plan.branches.filter(
    (branch) =>
      branch.enabled &&
      branch.priority === "required" &&
      untried.has(gatherWorkId(branch.branchId)),
  );
  const claiming = new Set(owed.map((branch) => branch.branchId));
  for (const id of claiming) {
    for (const dependency of branchOf(plan, id)!.dependsOn) claiming.add(dependency);
  }
  return claiming.has(candidateId) ? 0 : owed.length;
}

/**
 * Returns the titles of the optional branches a branch waits for that ended failed, skipped or
 * blocked, in the order of its dependencies.
 */
export function dependencyGapTitles(
  plan: ResearchPlan,
  branchId: string,
  executions: readonly BranchExecution[],
): string[] {
  const stateOf = branchStates(executions);
  return (branchOf(plan, branchId)?.dependsOn ?? [])
    .filter((id) => isGap(plan, id, stateOf.get(id)))
    .map((id) => branchOf(plan, id)!.title);
}

/** Tells whether a dependency is optional and ended without completing, so its dependant goes on. */
function isGap(
  plan: ResearchPlan,
  branchId: string,
  state: BranchExecution["state"] | undefined,
): boolean {
  return (
    state !== undefined &&
    UNCOMPLETED_STATES.includes(state) &&
    branchOf(plan, branchId)?.priority === "optional"
  );
}

function branchStates(
  executions: readonly BranchExecution[],
): Map<string, BranchExecution["state"]> {
  return new Map(executions.map((execution) => [execution.branchId, execution.state]));
}

function branchOf(plan: ResearchPlan, branchId: string): ResearchBranch | undefined {
  return plan.branches.find((branch) => branch.branchId === branchId);
}

function gatherWorkId(branchId: string): string {
  return `${branchId}-gather-1`;
}

/** Intersects a branch source scope with the chat's scope; null when they share no source. */
export function intersectScope(
  branch: ResearchSourceScope,
  chat: ResearchSourceScope,
): ResearchSourceScope | null {
  const index = branch !== "webOnly" && chat !== "webOnly";
  const web = branch !== "indexOnly" && chat !== "indexOnly";
  if (index && web) return "indexAndWeb";
  if (index) return "indexOnly";
  return web ? "webOnly" : null;
}

/**
 * Drops the run reference of every execution, discovery test and verification follow-up whose
 * session is no longer the one mapped to its branch, as after a refused session was replaced.
 */
export function withoutStaleRunRefs(
  state: ResearchState,
  sessionByBranch: Readonly<Record<string, string>>,
): ResearchState {
  const current = (execution: BranchExecution): BranchExecution => {
    if (!execution.runRef || sessionByBranch[execution.branchId] === execution.runRef.sessionId) {
      return execution;
    }
    const { runRef: _stale, ...rest } = execution;
    return rest;
  };
  return {
    ...state,
    executions: state.executions.map(current),
    discovery: state.discovery
      ? { ...state.discovery, executions: state.discovery.executions.map(current) }
      : null,
    verification: state.verification
      ? { ...state.verification, followUps: state.verification.followUps.map(current) }
      : null,
  };
}
