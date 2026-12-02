import type { Translate } from "@adapters/i18n";
import type { ResearchBranch } from "@core/research/deepResearch";

const WAITS = "wait";
const DOES_NOT_WAIT = "none";

export interface DependencyEditor {
  drop(branchId: string): void;
  selected(): string[];
}

/**
 * Renders one line per other saved branch with a selector of whether the edited row waits for it.
 * A line is dropped when its branch is removed from the plan, and the selected branches are read
 * back in plan order.
 */
export function renderDependencyEditor(
  itemEl: HTMLElement,
  saved: readonly ResearchBranch[],
  branch: ResearchBranch | null,
  t: Translate,
): DependencyEditor {
  const lines = new Map<string, { lineEl: HTMLElement; select: HTMLSelectElement }>();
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
    select.value = branch?.dependsOn.includes(other.branchId) ? WAITS : DOES_NOT_WAIT;
    lines.set(other.branchId, { lineEl, select });
  }
  return {
    drop(branchId) {
      lines.get(branchId)?.lineEl.remove();
      lines.delete(branchId);
    },
    selected: () => [...lines].flatMap(([id, line]) => (line.select.value === WAITS ? [id] : [])),
  };
}
