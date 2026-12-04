import type { Translate } from "@adapters/i18n";
import { sourceBlocker, type ResearchBranch } from "@core/research/deepResearch";

export interface EditorSource {
  readonly branch: ResearchBranch;
  readonly number: number;
}

interface SourceControls {
  focusTarget(): HTMLElement | null;
  clear(): void;
  update(
    target: ResearchBranch,
    number: number,
    nodes: readonly ResearchBranch[],
    saved: ReadonlyMap<string, EditorSource>,
  ): void;
}

/** Renders selected sources and their choices in an expanded editor row. */
export function renderEditorSources(
  parent: HTMLElement,
  t: Translate,
  setSource: (id: string, checked: boolean) => void,
): SourceControls {
  const bar = parent.createDiv({ cls: "attest-research-editor__source-bar" });
  bar.createSpan({
    cls: "attest-research-editor__source-label",
    text: t("chat.deepResearch.editor.source.label"),
  });
  const chips = bar.createDiv({ cls: "attest-research-editor__chips" });
  const picker = parent.createDiv({
    cls: "attest-research-editor__picker",
    attr: { role: "group", tabindex: "-1" },
  });
  return {
    focusTarget() {
      return picker.hidden ? null : (picker.querySelector("input") ?? picker);
    },
    clear() {
      picker.empty();
      picker.hidden = true;
    },
    update(target, number, nodes, saved) {
      chips.empty();
      for (const id of new Set(target.dependsOn)) {
        const source = saved.get(id);
        if (source) renderSourceChip(chips, target, source, t, () => setSource(id, false));
      }
      picker.empty();
      const heading = t("chat.deepResearch.editor.source.title", { number });
      picker.setAttribute("aria-label", heading);
      picker.createDiv({ cls: "attest-research-editor__source-label", text: heading });
      for (const [id, source] of saved) {
        if (id === target.branchId) continue;
        renderSourceOption(picker, target, source, nodes, t, setSource);
      }
      picker.hidden = picker.childElementCount === 1;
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
  if (mode === "wait") {
    chip.createSpan({
      text: t("chat.deepResearch.editor.source.waitOnly"),
      cls: "attest-research-editor__source-label",
    });
  }
  if (target.enabled && !branch.enabled) {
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
  setSource: (id: string, checked: boolean) => void,
): void {
  const { branch, number } = source;
  const { branchId } = branch;
  const blocker = sourceBlocker(nodes, target.branchId, branchId);
  const row = picker.createEl(blocker ? "div" : "label", {
    cls: "attest-research-editor__source-option",
    attr: { "data-source-id": branchId },
  });
  const checked = target.handoffFrom?.includes(branchId) ?? false;
  if (!blocker) {
    const checkbox = row.createEl("input", {
      attr: { type: "checkbox", "data-editor-focus": `select-${branchId}` },
    });
    checkbox.checked = checked;
    checkbox.addEventListener("change", () => setSource(branchId, checkbox.checked));
  }
  const title = row.createSpan({ cls: "attest-research-editor__source-name" });
  title.createSpan({ text: String(number), cls: "attest-research-editor__source-number" });
  title.appendText(" · ");
  title.createSpan({
    text: branch.title || t("chat.deepResearch.editor.titlePlaceholder"),
    attr: { dir: "auto" },
  });
  if (!checked && target.dependsOn.includes(branchId)) {
    row.createSpan({
      cls: "attest-research-editor__source-label",
      text: t("chat.deepResearch.editor.source.waitSaved"),
    });
  }
  if (blocker) {
    row.createSpan({
      cls: "attest-research-editor__source-label",
      text: t(`chat.deepResearch.editor.source.${blocker}`, { number }),
    });
  }
}
