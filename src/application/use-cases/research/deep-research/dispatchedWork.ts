import {
  BRANCH_CLAIMS_INSTRUCTION,
  BRANCH_TASK_WRAPPER_CHARS,
  DATA_TABLE_INSTRUCTION,
  DEFAULT_RESEARCH_LANGUAGE,
  MAX_BRANCH_BRIEF_CHARS,
  MAX_COMPOSED_BRANCH_TASK_CHARS,
  branchTaskText,
  type BranchPageReading,
  closedTaskPart,
  composeHandoff,
  dependencyGapText,
  dependencyGapTitles,
  type BranchExecution,
  type BranchHandoff,
  type ResearchPlan,
  type ResearchWork,
} from "@core/research/deepResearch";
import { redactSensitiveText } from "@shared";

/**
 * Returns a work as it is dispatched: with its full task and, when its branch receives results, the
 * sources behind the markers its answer may hold.
 */
export function dispatchedWork(
  work: ResearchWork,
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  language: string = DEFAULT_RESEARCH_LANGUAGE,
  pageReading?: BranchPageReading,
): ResearchWork {
  const handoff = handoffOf(work, plan, executions);
  return {
    ...work,
    task: branchTaskText(
      dispatchedTask(work, plan, executions, handoff?.text ?? ""),
      language,
      pageReading,
    ),
    ...(handoff ? { priorCitations: handoff.priorCitations } : {}),
  };
}

/**
 * Returns what a work receives from other branches, or null for a work of a branch that receives
 * nothing. Only a gather work is handed results; another work of a receiving branch gets no source
 * for any marker, so that markers it repeats from the branch session are removed.
 */
function handoffOf(
  work: ResearchWork,
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
): BranchHandoff | null {
  if (work.kind === "gather") {
    return composeHandoff(plan, work.branchId, executions, redactSensitiveText);
  }
  const branch = plan.branches.find((entry) => entry.branchId === work.branchId);
  return branch?.handoffFrom?.length ? { text: "", priorCitations: {} } : null;
}

/**
 * Returns the bounded task of a work. A gather brief is followed by the note on the optional
 * branches it waits for that did not complete, the handed-over results, and the requests for claims
 * and for a table of figures.
 */
function dispatchedTask(
  work: ResearchWork,
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  handoff: string,
): string {
  if (work.kind !== "gather") {
    return dispatchedPart(work.task, MAX_COMPOSED_BRANCH_TASK_CHARS - BRANCH_TASK_WRAPPER_CHARS);
  }
  const missing = dependencyGapTitles(plan, work.branchId, executions);
  const gap = dependencyGapText(missing.map((title) => redactSensitiveText(title)));
  const brief = dispatchedPart(work.task, MAX_BRANCH_BRIEF_CHARS);
  return [brief, gap, handoff, BRANCH_CLAIMS_INSTRUCTION, DATA_TABLE_INSTRUCTION]
    .filter(Boolean)
    .join("\n\n");
}

/** Redacts a task part, cuts it to its bound and closes its ending without passing that bound. */
function dispatchedPart(text: string, max: number): string {
  const redacted = redactSensitiveText(text);
  const part = closedTaskPart(redacted.slice(0, max));
  return part.length <= max ? part : closedTaskPart(redacted.slice(0, max - 1));
}
