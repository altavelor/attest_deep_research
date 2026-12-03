import type { Translate } from "@adapters/i18n";
import type { ResearchBranch } from "@core/research/deepResearch";

const taskObservers = new WeakMap<HTMLElement, ResizeObserver>();
const stagesClass = ".attest-research-plan__stages";
let nextTaskId = 0;

export interface PlanTask {
  taskEl: HTMLElement;
  refresh(): void;
}

/** Renders a literal task with a disclosure that is shown when more than two lines are needed. */
export function renderPlanTask(
  itemEl: HTMLElement,
  branch: ResearchBranch,
  openTasks: Set<string>,
  t: Translate,
): PlanTask {
  const id = `attest-plan-task-${++nextTaskId}`;
  const taskEl = itemEl.createDiv({
    cls: "attest-research-card__branch-task attest-research-plan-branch__task",
    text: branch.task,
    attr: { id, dir: "auto" },
  });
  const toggle = itemEl.createEl("button", {
    cls: "attest-research-plan-branch__task-toggle",
    attr: { type: "button", "aria-controls": id },
  });
  toggle.hidden = true;
  const win = taskEl.ownerDocument.defaultView;
  const update = (): void => {
    const expanded = openTasks.has(branch.branchId);
    taskEl.toggleClass(
      "attest-research-plan-branch__task--clamped",
      !!win?.ResizeObserver && !expanded,
    );
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setText(
      t(expanded ? "chat.deepResearch.stage.collapseTask" : "chat.deepResearch.stage.showTask"),
    );
  };
  toggle.addEventListener("click", () => {
    if (!openTasks.delete(branch.branchId)) openTasks.add(branch.branchId);
    update();
  });
  update();
  return {
    taskEl,
    refresh: () => {
      const lineHeight = Number.parseFloat(win?.getComputedStyle(taskEl).lineHeight ?? "");
      toggle.hidden = !(taskEl.scrollHeight > Math.round(lineHeight * 2));
    },
  };
}

/** Tracks width and line-height changes for the rendered tasks. */
export function observePlanTasks(stagesEl: HTMLElement, tasks: readonly PlanTask[]): void {
  const ResizeObserver = stagesEl.ownerDocument.defaultView?.ResizeObserver;
  if (!ResizeObserver) return;
  const byElement = new Map(tasks.map(({ taskEl, refresh }) => [taskEl, refresh]));
  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) byElement.get(target as HTMLElement)?.();
  });
  for (const { taskEl } of tasks) observer.observe(taskEl);
  taskObservers.set(stagesEl, observer);
}

/** Disconnects the task observers before a plan is replaced or the transcript is closed. */
export function disposePlanTaskObservers(containerEl: HTMLElement): void {
  for (const stagesEl of containerEl.querySelectorAll<HTMLElement>(stagesClass)) {
    taskObservers.get(stagesEl)?.disconnect();
    taskObservers.delete(stagesEl);
  }
}
