import type { Translate } from "@adapters/i18n";
import type { ResearchPlanEditRequest } from "@application/use-cases/chat";
import {
  addedBranches,
  MAX_RESEARCH_BRANCHES,
  maxEnabledBranches,
  moveWithinStage,
  planStages,
  sendsIndexResultsToWeb,
  withoutInactiveDependencies,
  type ResearchBranch,
  type ResearchPlan,
  type ResearchState,
} from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import type { ResearchCardContext } from "./researchCardContext";
import { renderOmissionsEditor } from "./researchOmissionsEditor";
import { renderPlanEditorRow, type EditorRow } from "./researchPlanEditorRow";
import { bindResearchRowDrag } from "./researchRowDrag";
import { createResearchRowMenu } from "./researchRowMenu";

const EDITOR = "attest-research-editor";
const editorDisposers = new WeakMap<HTMLElement, () => void>();

/** Releases active gestures and the row menu before a plan editor is replaced. */
export function disposePlanEditors(container: HTMLElement): void {
  for (const editor of container.querySelectorAll<HTMLElement>(`.${EDITOR}`)) {
    editorDisposers.get(editor)?.();
    editorDisposers.delete(editor);
  }
}

interface StageGroup {
  readonly section: HTMLElement;
  readonly list: HTMLOListElement;
}

/** Renders the unsaved plan and moves its existing editor rows as sources change their stages. */
export function renderPlanEditor(
  parentEl: HTMLElement,
  state: ResearchState,
  plan: ResearchPlan,
  context: ResearchCardContext,
  onCancel: () => void,
): void {
  const { t } = context;
  const editor = parentEl.createDiv({ cls: EDITOR });
  markVerbatim(editor);
  editor.createEl("h3", {
    cls: `${EDITOR}__heading attest-research-card__title`,
    text: t("chat.deepResearch.editor.heading"),
  });
  const stagesEl = editor.createDiv({ cls: `${EDITOR}__stages` });
  const groups = new Map<number, StageGroup>();
  let rows: EditorRow[] = [];
  const removed: string[] = [];
  let displayOrder: EditorRow[] = [];
  let effectiveOrder: readonly ResearchBranch[] = [];
  const live = editor.createDiv({
    cls: `${EDITOR}__move-status`,
    attr: { role: "status", "aria-live": "polite" },
  });
  const rowMenu = createResearchRowMenu(t);
  const rowDrag = bindResearchRowDrag(stagesEl, (branchId, position, handle) => {
    const row = rows.find((item) => item.branchId === branchId);
    if (row) move(row, position, handle);
  });
  const closeInteractions = (): void => {
    rowDrag.cancel();
    rowMenu.close();
  };
  editorDisposers.set(editor, () => {
    rowDrag.dispose();
    rowMenu.close();
  });

  const addButton = editor.createEl("button", {
    cls: `${EDITOR}__add-branch`,
    text: t("chat.deepResearch.action.addBranch"),
    attr: { type: "button" },
  });
  const limitEl = editor.createDiv({
    cls: "attest-research-card__notice",
    attr: { role: "status" },
  });
  const maxEnabled = maxEnabledBranches(plan);
  const change = (): void => {
    markChanged();
    refresh();
  };
  const refresh = (): void => {
    closeInteractions();
    const active = stagesEl.ownerDocument.activeElement as HTMLElement | null;
    const activeRow = rows.find((row) => row.itemEl.contains(active));
    const rowById = new Map(rows.map((row) => [row.branchId, row]));
    const draft = rows.map((row) => row.read());
    const draftById = new Map(draft.map((branch) => [branch.branchId, branch]));
    effectiveOrder = withoutInactiveDependencies(draft);
    const displayedPlan = { ...plan, branches: effectiveOrder };
    const stages = planStages(effectiveOrder);
    const displayed = stages.flatMap((stage) => stage.nodes);
    const numbered = displayed.map((branch, index) => ({ branch, number: index + 1 }));
    const savedSources = new Map(
      numbered
        .filter(({ branch }) => rowById.get(branch.branchId)?.saved)
        .map(({ branch, number }) => [
          branch.branchId,
          { branch: draftById.get(branch.branchId)!, number },
        ]),
    );
    displayOrder = displayed.map(({ branchId }) => rowById.get(branchId)!);
    for (const { level, nodes } of stages) {
      const group = stageGroup(stagesEl, groups, level, t);
      nodes.forEach((branch, index) => {
        const row = rowById.get(branch.branchId)!;
        const next = group.list.children.item(index);
        if (next !== row.itemEl) group.list.insertBefore(row.itemEl, next);
        row.update({
          number: displayOrder.indexOf(row) + 1,
          sources: numbered
            .filter(({ branch: source }) => branch.dependsOn.includes(source.branchId))
            .map(({ number }) => number),
          dependants: numbered
            .filter(({ branch: other }) => other.dependsOn.includes(branch.branchId))
            .map(({ number }) => number),
          position: index,
          stageSize: nodes.length,
          warning: branch.enabled && sendsIndexResultsToWeb(displayedPlan, branch),
          nodes: draft,
          savedSources,
        });
      });
    }
    for (const [level, group] of groups) {
      if (stages.some((stage) => stage.level === level)) continue;
      group.section.remove();
      groups.delete(level);
    }

    const enabled = draft.filter((branch) => branch.enabled).length;
    const limit =
      rows.length >= MAX_RESEARCH_BRANCHES
        ? t("chat.deepResearch.editor.totalLimit", { max: MAX_RESEARCH_BRANCHES })
        : enabled >= maxEnabled
          ? t("chat.deepResearch.editor.enabledLimit", { max: maxEnabled })
          : "";
    addButton.disabled = limit !== "";
    limitEl.setText(limit);
    limitEl.hidden = !limit;
    limitEl.toggleClass("attest-research-card__notice--error", enabled > maxEnabled);
    if (active && activeRow) activeRow.restoreFocus(active);
  };

  const move = (row: EditorRow, position: number, control: HTMLElement): void => {
    const ordered = moveWithinStage(effectiveOrder, row.branchId, position);
    if (ordered === effectiveOrder) return;
    const byId = new Map(rows.map((item) => [item.branchId, item]));
    rows = ordered.map(({ branchId }) => byId.get(branchId)!);
    change();
    row.restoreFocus(control);
    live.setText(t("chat.deepResearch.editor.moved", { number: displayOrder.indexOf(row) + 1 }));
  };
  const remove = (row: EditorRow): void => {
    const index = rows.indexOf(row);
    const hadFocus = row.itemEl.contains(editor.ownerDocument.activeElement);
    rows.splice(index, 1);
    if (row.saved) {
      removed.push(row.branchId);
      for (const other of rows) other.dropSource(row.branchId);
    }
    row.itemEl.remove();
    change();
    if (hadFocus) addButton.focus({ preventScroll: true });
  };
  const newRow = (branch: ResearchBranch, saved: boolean): EditorRow => {
    const row = renderPlanEditorRow(editor.ownerDocument, branch, saved, t, {
      refresh,
      change,
      move,
      remove,
      openMenu: rowMenu.open,
    });
    rows.push(row);
    return row;
  };
  for (const branch of plan.branches) newRow(branch, true);
  addButton.addEventListener("click", () => {
    if (addButton.disabled) return;
    const [branch] = addedBranches(
      plan.branches,
      [{ title: "", task: "" }],
      rows.map((row) => row.branchId),
    );
    const row = newRow(branch!, false);
    change();
    row.title.focus();
  });

  const omissionsEl = editor.createEl("details", { cls: `${EDITOR}__omissions` });
  const omissionsToggle = omissionsEl.createEl("summary");
  const updateOmissionsCount = (): void =>
    omissionsToggle.setText(t("chat.deepResearch.stage.omissions", { count: omissions().length }));
  const omissions = renderOmissionsEditor(omissionsEl, plan.knownOmissions, t, () => {
    updateOmissionsCount();
    markChanged();
  });
  updateOmissionsCount();
  const markChanged = renderSaveControls(editor, context, onCancel, () => {
    closeInteractions();
    return editRequest(state, displayOrder, removed, omissions());
  });
  refresh();
}

function stageGroup(
  host: HTMLElement,
  groups: Map<number, StageGroup>,
  level: number,
  t: Translate,
): StageGroup {
  const existing = groups.get(level);
  if (existing) return existing;
  const section = host.createEl("section", {
    cls: `${EDITOR}__stage`,
    attr: { "data-stage": String(level) },
  });
  const following = [...host.children].find(
    (child) => Number(child.getAttribute("data-stage")) > level,
  );
  if (following) host.insertBefore(section, following);
  section.createEl("h4", { text: t("chat.deepResearch.stage.title", { number: level + 1 }) });
  if (level === 0) {
    section.createDiv({
      cls: `${EDITOR}__priority-hint`,
      text: t("chat.deepResearch.editor.priorityHint"),
    });
  }
  const list = section.createEl("ol", { cls: `${EDITOR}__stage-items`, attr: { role: "list" } });
  groups.set(level, { section, list });
  return { section, list };
}

function editRequest(
  state: ResearchState,
  rows: readonly EditorRow[],
  removed: readonly string[],
  knownOmissions: readonly string[],
): ResearchPlanEditRequest {
  const branches: ResearchPlanEditRequest["branches"][number][] = [];
  const added: NonNullable<ResearchPlanEditRequest["added"]>[number][] = [];
  const order: (string | number)[] = [];
  for (const row of rows) {
    const { branchId, title, task, priority, enabled, dependsOn, handoffFrom } = row.read();
    if (row.saved) {
      branches.push({ branchId, title, task, priority, enabled, dependsOn, handoffFrom });
      order.push(branchId);
    } else if (title.trim() || task.trim()) {
      order.push(added.length);
      added.push({ title, task, dependsOn, handoffFrom });
    }
  }
  return {
    researchId: state.researchId,
    decisionId: state.pending!.decisionId,
    expectedRevision: state.revision,
    branches,
    added,
    removed: [...removed],
    order,
    knownOmissions,
  };
}

function renderSaveControls(
  editor: HTMLElement,
  { t, onEditPlan }: ResearchCardContext,
  onCancel: () => void,
  request: () => ResearchPlanEditRequest,
): () => void {
  const footer = editor.createDiv({ cls: `${EDITOR}__footer` });
  const error = footer.createDiv({
    cls: "attest-research-card__notice attest-research-card__notice--error",
    attr: { role: "alert" },
  });
  error.hidden = true;
  const actions = footer.createDiv({ cls: `${EDITOR}__actions` });
  const status = actions.createSpan({ cls: `${EDITOR}__status`, attr: { role: "status" } });
  const cancel = actions.createEl("button", {
    cls: "attest-research-card__action",
    text: t("chat.deepResearch.editor.discard"),
    attr: { type: "button" },
  });
  const save = actions.createEl("button", {
    cls: "attest-research-card__action mod-cta",
    text: t("chat.deepResearch.editor.save"),
    attr: { type: "button" },
  });
  cancel.addEventListener("click", onCancel);
  save.addEventListener("click", () => {
    if (save.disabled || !onEditPlan) return;
    const saveFocused = save === editor.ownerDocument.activeElement;
    save.disabled = true;
    cancel.disabled = true;
    error.hidden = true;
    void onEditPlan(request()).then((result) => {
      if (result.ok) return;
      error.setText(t("chat.deepResearch.editFailed", { reason: result.message }));
      error.hidden = false;
      save.disabled = false;
      cancel.disabled = false;
      if (saveFocused && editor.ownerDocument.activeElement === editor.ownerDocument.body) {
        save.focus({ preventScroll: true });
      }
    });
  });
  return () => status.setText(t("chat.deepResearch.editor.unsaved"));
}
