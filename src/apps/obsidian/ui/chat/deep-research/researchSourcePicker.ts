import type { Translate } from "@adapters/i18n";
import { sourceBlocker, type ResearchBranch } from "@core/research/deepResearch";

const SOURCE_MODES = ["none", "wait", "receive"] as const;

export type SourceMode = (typeof SOURCE_MODES)[number];

export interface EditorSource {
  readonly branch: ResearchBranch;
  readonly number: number;
}

interface SourceControls {
  readonly add: HTMLButtonElement;
  close(): void;
  update(
    target: ResearchBranch,
    number: number,
    nodes: readonly ResearchBranch[],
    saved: ReadonlyMap<string, EditorSource>,
    pickerOpen: boolean,
  ): void;
}

/** Renders selected sources and creates the full list of choices when its picker opens. */
export function renderEditorSources(
  parent: HTMLElement,
  t: Translate,
  togglePicker: () => void,
  setSource: (id: string, mode: SourceMode) => void,
): SourceControls {
  const bar = parent.createDiv({ cls: "attest-research-editor__source-bar" });
  bar.createSpan({
    cls: "attest-research-editor__source-label",
    text: t("chat.deepResearch.editor.source.label"),
  });
  const chips = bar.createDiv({ cls: "attest-research-editor__chips" });
  const add = bar.createEl("button", {
    cls: "attest-research-editor__add-source",
    text: t("chat.deepResearch.editor.source.add"),
    attr: { type: "button", "aria-expanded": "false" },
  });
  add.addEventListener("click", togglePicker);
  const pickerSlot = parent.createDiv();
  return {
    add,
    close() {
      pickerSlot.empty();
      add.setAttribute("aria-expanded", "false");
    },
    update(target, number, nodes, saved, pickerOpen) {
      chips.empty();
      for (const id of new Set(target.dependsOn)) {
        const source = saved.get(id);
        if (source) renderSourceChip(chips, target, source, t, () => setSource(id, "none"));
      }
      pickerSlot.empty();
      add.hidden = ![...saved.keys()].some((id) => id !== target.branchId);
      add.setAttribute("aria-expanded", String(pickerOpen && !add.hidden));
      if (pickerOpen && !add.hidden) {
        const picker = pickerSlot.createDiv({
          cls: "attest-research-editor__picker",
          attr: {
            role: "group",
            "aria-label": t("chat.deepResearch.editor.source.title", { number }),
          },
        });
        picker.createDiv({
          cls: "attest-research-editor__source-label",
          text: t("chat.deepResearch.editor.source.title", { number }),
        });
        for (const [id, source] of saved) {
          if (id === target.branchId) continue;
          renderSourceOption(picker, target, source, nodes, t, setSource);
        }
      }
    },
  };
}

function renderSourceChip(
  parent: HTMLElement,
  target: ResearchBranch,
  source: EditorSource,
  t: Translate,
  onRemove: () => void,
): void {
  const { branch, number } = source;
  const mode = target.handoffFrom?.includes(branch.branchId) ? "receive" : "wait";
  const chip = parent.createSpan({
    cls: `attest-research-editor__chip attest-research-editor__chip--${mode}`,
    attr: { "data-source-id": branch.branchId },
  });
  chip.createSpan({ text: String(number), cls: "attest-research-editor__source-number" });
  chip.createSpan({
    text: branch.title || t("chat.deepResearch.editor.titlePlaceholder"),
    attr: { dir: "auto" },
  });
  const label = t(`chat.deepResearch.editor.source.${mode}`);
  chip.createSpan({ text: label, cls: "attest-research-editor__source-label" });
  if (!branch.enabled || !target.enabled) {
    chip.createSpan({
      text: t("chat.deepResearch.editor.source.ignored"),
      cls: "attest-research-editor__source-label",
    });
  }
  const remove = chip.createEl("button", {
    cls: "attest-research-editor__icon",
    text: "×",
    attr: {
      type: "button",
      "aria-label": t("chat.deepResearch.editor.source.remove", { number }),
      "data-editor-focus": `remove-${branch.branchId}`,
    },
  });
  remove.addEventListener("click", onRemove);
}

function renderSourceOption(
  picker: HTMLElement,
  target: ResearchBranch,
  source: EditorSource,
  nodes: readonly ResearchBranch[],
  t: Translate,
  setSource: (id: string, mode: SourceMode) => void,
): void {
  const { branch, number } = source;
  const { branchId } = branch;
  const row = picker.createDiv({
    cls: "attest-research-editor__source-option",
    attr: { "data-source-id": branchId },
  });
  const title = row.createDiv({ cls: "attest-research-editor__source-name" });
  title.createSpan({ text: String(number), cls: "attest-research-editor__source-number" });
  title.appendText(" · ");
  title.createSpan({
    text: branch.title || t("chat.deepResearch.editor.titlePlaceholder"),
    attr: { dir: "auto" },
  });
  const blocker = sourceBlocker(nodes, target.branchId, branchId);
  if (blocker) {
    row.createDiv({
      cls: "attest-research-editor__source-label",
      text: t(`chat.deepResearch.editor.source.${blocker}`, { number }),
    });
    return;
  }
  const selected = target.handoffFrom?.includes(branchId)
    ? "receive"
    : target.dependsOn.includes(branchId)
      ? "wait"
      : "none";
  const choices = row.createDiv({
    cls: "attest-research-editor__source-choices",
    attr: { role: "group", "aria-label": title.textContent ?? "" },
  });
  for (const mode of SOURCE_MODES) {
    const button = choices.createEl("button", {
      text: t(`chat.deepResearch.editor.source.${mode}`),
      attr: {
        type: "button",
        "aria-pressed": String(mode === selected),
        "data-editor-focus": `select-${mode}-${branchId}`,
      },
    });
    button.addEventListener("click", () => setSource(branchId, mode));
  }
}
