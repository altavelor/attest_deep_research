import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { MAX_RESEARCH_TEXT_CHARS, type ResearchBranch } from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import { renderEditorSources, type EditorSource } from "./researchSourcePicker";
import { ROW_DRAG_HANDLE_CLASS } from "./researchRowDrag";
import type { createResearchRowMenu } from "./researchRowMenu";

const MAX_TITLE_CHARS = 200;
const ROW = "attest-research-editor__item";

export interface EditorRow {
  readonly itemEl: HTMLLIElement;
  readonly headEl: HTMLElement;
  readonly saved: boolean;
  readonly branchId: string;
  readonly title: HTMLInputElement;
  read(): ResearchBranch;
  dropSource(id: string): void;
  update(view: RowView): void;
  restoreFocus(control: HTMLElement): void;
}

interface RowView {
  readonly number: number;
  readonly sources: readonly number[];
  readonly dependants: readonly number[];
  readonly position: number;
  readonly stageSize: number;
  readonly warning: boolean;
  readonly nodes: readonly ResearchBranch[];
  readonly savedSources: ReadonlyMap<string, EditorSource>;
}

interface RowActions {
  refresh(): void;
  change(): void;
  move(row: EditorRow, position: number, control: HTMLElement): void;
  remove(row: EditorRow): void;
  openMenu: ReturnType<typeof createResearchRowMenu>["open"];
}

/** Creates a draft row whose inputs stay in place when its stage, labels or sources change. */
export function renderPlanEditorRow(
  ownerDocument: Document,
  branch: ResearchBranch,
  saved: boolean,
  t: Translate,
  actions: RowActions,
): EditorRow {
  const { branchId } = branch;
  const itemEl = ownerDocument.createElement("li");
  itemEl.className = saved ? ROW : `${ROW} ${ROW}--added`;
  itemEl.dataset.branchId = branchId;
  const headEl = itemEl.createDiv({ cls: "attest-research-editor__row-head" });
  const handle = rowButton(headEl, "⠿");
  handle.classList.add(ROW_DRAG_HANDLE_CLASS);
  const enabled = saved ? headEl.createEl("input", { attr: { type: "checkbox" } }) : null;
  if (enabled) enabled.checked = branch.enabled;
  const number = headEl.createSpan({ cls: "attest-research-editor__number" });
  const label = headEl.createSpan({
    cls: "attest-research-editor__title",
    attr: { dir: "auto" },
  });
  const title = headEl.createEl("input", {
    cls: "attest-research-card__editor-title",
    attr: {
      type: "text",
      maxlength: String(MAX_TITLE_CHARS),
      placeholder: t("chat.deepResearch.editor.titlePlaceholder"),
      dir: "auto",
    },
  });
  title.value = branch.title;
  const optional = headEl.createSpan({
    cls: "attest-research-plan-branch__tag attest-research-editor__optional",
    text: t("chat.deepResearch.card.optional"),
  });
  const summary = headEl.createSpan({ cls: "attest-research-editor__summary" });
  const controls = headEl.createDiv({ cls: "attest-research-editor__controls" });
  const menu = rowButton(controls, "⋯");
  menu.setAttribute("aria-haspopup", "menu");
  const expand = rowButton(controls, "");
  const chevron = expand.createSpan({
    cls: "attest-research-editor__chevron",
    attr: { "aria-hidden": "true" },
  });
  setIcon(chevron, "chevron-down");

  const body = itemEl.createDiv({ cls: "attest-research-editor__body" });
  const priority = saved ? renderPriority(body, branch, t) : null;
  const task = body.createEl("textarea", {
    cls: "attest-research-card__editor-task",
    attr: {
      maxlength: String(MAX_RESEARCH_TEXT_CHARS),
      placeholder: t("chat.deepResearch.editor.taskPlaceholder"),
      dir: "auto",
      rows: "3",
    },
  });
  task.value = branch.task;
  const initialTaskValue = task.value;
  let open = !saved;
  let position = 0;
  let stageSize = 1;
  let canPickSource = false;
  let dependsOn = branch.dependsOn;
  let handoffFrom = branch.handoffFrom ?? [];
  const sourceControls = renderEditorSources(body, t, (id, checked) => {
    const nextDepends = selectSource(dependsOn, id, checked);
    const nextHandoff = selectSource(handoffFrom, id, checked);
    if (nextDepends === dependsOn && nextHandoff === handoffFrom) return;
    dependsOn = nextDepends;
    handoffFrom = nextHandoff;
    actions.change();
  });
  const warning = renderHandoffWarning(body, t);
  warning.setAttribute("role", "status");

  const row: EditorRow = {
    itemEl,
    headEl,
    saved,
    branchId,
    title,
    read: () => ({
      ...branch,
      title: title.value,
      task: task.value === initialTaskValue ? branch.task : task.value,
      enabled: enabled?.checked ?? branch.enabled,
      priority: priority
        ? priority.value === "optional"
          ? "optional"
          : "required"
        : branch.priority,
      dependsOn,
      handoffFrom,
    }),
    dropSource(id) {
      dependsOn = selectSource(dependsOn, id, false);
      handoffFrom = selectSource(handoffFrom, id, false);
    },
    update(view) {
      const branch = row.read();
      const values = { number: view.number };
      number.setText(String(view.number));
      itemEl.toggleClass(`${ROW}--disabled`, !branch.enabled);
      itemEl.toggleClass(`${ROW}--open`, open);
      enabled?.setAttribute("aria-label", t("chat.deepResearch.editor.enabled", values));
      title.setAttribute("aria-label", t("chat.deepResearch.editor.titleField", values));
      task.setAttribute("aria-label", t("chat.deepResearch.editor.taskField", values));
      label.setText(branch.title || t("chat.deepResearch.editor.titlePlaceholder"));
      label.title = branch.title;
      label.hidden = open;
      title.hidden = !open;
      optional.hidden = open || branch.priority !== "optional";
      updateSummary(summary, view, t);
      summary.hidden = open || (!view.sources.length && !view.dependants.length);
      position = view.position;
      stageSize = view.stageSize;
      canPickSource = view.savedSources.size > (saved ? 1 : 0);
      labelButton(handle, t("chat.deepResearch.editor.drag", values));
      labelButton(menu, t("chat.deepResearch.editor.menu", values));
      const expandText = t(
        open ? "chat.deepResearch.editor.collapse" : "chat.deepResearch.editor.expand",
        values,
      );
      labelButton(expand, expandText);
      expand.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
      if (open) {
        sourceControls.update(branch, view.number, view.nodes, view.savedSources);
        warning.hidden = !view.warning;
      }
    },
    restoreFocus(control) {
      const key = control.dataset.editorFocus;
      const target = key
        ? ([...itemEl.querySelectorAll<HTMLElement>("[data-editor-focus]")].find(
            (element) => element.dataset.editorFocus === key,
          ) ??
          sourceControls.focusTarget() ??
          expand)
        : control;
      if (target !== itemEl.ownerDocument.activeElement) target.focus({ preventScroll: true });
    },
  };

  for (const field of [title, task]) field.addEventListener("input", actions.change);
  enabled?.addEventListener("change", actions.change);
  priority?.addEventListener("change", actions.change);
  for (const control of [handle, menu, expand]) {
    control.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
    control.addEventListener("keydown", (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      actions.move(row, position + (event.key === "ArrowUp" ? -1 : 1), control);
    });
  }
  menu.addEventListener("click", () => {
    actions.openMenu(menu, {
      position,
      stageSize,
      saved,
      enabled: enabled?.checked ?? branch.enabled,
      canPickSource,
      hasSources: dependsOn.length > 0,
      move: (position) => actions.move(row, position, menu),
      openSources() {
        open = true;
        actions.refresh();
        sourceControls.focusTarget()?.focus();
      },
      clearSources() {
        dependsOn = [];
        handoffFrom = [];
        actions.change();
      },
      toggleEnabled() {
        if (!enabled) return;
        enabled.checked = !enabled.checked;
        actions.change();
      },
      remove: () => actions.remove(row),
    });
  });
  expand.addEventListener("click", () => {
    open = !open;
    if (!open) sourceControls.clear();
    actions.refresh();
  });
  return row;
}

function renderPriority(
  body: HTMLElement,
  branch: ResearchBranch,
  t: Translate,
): HTMLSelectElement {
  const label = body.createEl("label", { cls: "attest-research-editor__priority" });
  label.createSpan({ text: t("chat.deepResearch.editor.priority") });
  const priority = label.createEl("select", { cls: "dropdown" });
  priority.createEl("option", { value: "required", text: t("chat.deepResearch.card.required") });
  priority.createEl("option", { value: "optional", text: t("chat.deepResearch.card.optional") });
  priority.value = branch.priority;
  return priority;
}

function updateSummary(summary: HTMLElement, view: RowView, t: Translate): void {
  const incoming = view.sources.length > 0;
  const numbers = (incoming ? view.sources : view.dependants).join(", ");
  summary.setText(`${incoming ? "←" : "→"} ${numbers}`);
  const label = t(
    incoming
      ? "chat.deepResearch.editor.source.summary"
      : "chat.deepResearch.editor.source.dependants",
    { numbers },
  );
  summary.title = label;
  summary.setAttribute("aria-label", label);
}

function rowButton(parent: HTMLElement, text: string): HTMLButtonElement {
  return parent.createEl("button", {
    cls: "attest-research-editor__icon",
    text,
    attr: { type: "button" },
  });
}

function labelButton(button: HTMLButtonElement, label: string): void {
  button.setAttribute("aria-label", label);
  button.title = label;
}

function selectSource(ids: readonly string[], id: string, selected: boolean): readonly string[] {
  if (ids.includes(id) === selected) return ids;
  return selected ? [...ids, id] : ids.filter((source) => source !== id);
}
