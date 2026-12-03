import type { Translate } from "@adapters/i18n";
import {
  addedBranches,
  sendsIndexResultsToWeb,
  type ResearchBranch,
  type ResearchPlan,
} from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanView";

const WAITS = "wait";
const RECEIVES = "receive";
const DOES_NOT_WAIT = "none";

export interface DependencySelection {
  dependsOn: string[];
  handoffFrom: string[];
}

export interface DependencyEditor {
  drop(branchId: string): void;
  selected(): DependencySelection;
  shown(): ResearchBranch;
  warn(onScreen: ResearchPlan): void;
}

/**
 * Renders one line per other saved branch with a selector of whether the edited row waits for it
 * and receives its results, and warns when the plan on screen would send results from notes to its
 * web search. A line is dropped when its branch is removed, and selections are read in plan order.
 */
export function renderDependencyEditor(
  itemEl: HTMLElement,
  plan: ResearchPlan,
  saved: readonly ResearchBranch[],
  branch: ResearchBranch | null,
  t: Translate,
  onChange: () => void,
): DependencyEditor {
  const edited = branch ?? addedBranches(plan.branches, [{ title: "", task: "" }])[0]!;
  const lines = new Map<string, { lineEl: HTMLElement; select: HTMLSelectElement }>();
  const chosen = (...values: string[]): string[] =>
    [...lines].flatMap(([id, line]) => (values.includes(line.select.value) ? [id] : []));
  let warningEl: HTMLElement | null = null;
  const shown = (): ResearchBranch => ({ ...edited, handoffFrom: chosen(RECEIVES) });
  for (const other of saved) {
    if (other.branchId === branch?.branchId) continue;
    const lineEl = itemEl.createEl("label", { cls: "attest-research-card__dependency" });
    lineEl.createSpan({
      cls: "attest-research-card__dependency-title",
      text: t("chat.deepResearch.editor.dependency", { title: other.title }),
    });
    const select = lineEl.createEl("select", { cls: "dropdown" });
    select.createEl("option", {
      value: DOES_NOT_WAIT,
      text: t("chat.deepResearch.editor.dependencyNone"),
    });
    select.createEl("option", { value: WAITS, text: t("chat.deepResearch.editor.dependencyWait") });
    select.createEl("option", {
      value: RECEIVES,
      text: t("chat.deepResearch.editor.dependencyReceive"),
    });
    select.value = branch?.handoffFrom?.includes(other.branchId)
      ? RECEIVES
      : branch?.dependsOn.includes(other.branchId)
        ? WAITS
        : DOES_NOT_WAIT;
    select.addEventListener("change", onChange);
    lines.set(other.branchId, { lineEl, select });
  }
  return {
    drop(branchId) {
      lines.get(branchId)?.lineEl.remove();
      lines.delete(branchId);
    },
    selected: () => ({ dependsOn: chosen(WAITS, RECEIVES), handoffFrom: chosen(RECEIVES) }),
    shown,
    warn(onScreen) {
      warningEl?.remove();
      warningEl = sendsIndexResultsToWeb(onScreen, shown())
        ? renderHandoffWarning(itemEl, t)
        : null;
    },
  };
}
