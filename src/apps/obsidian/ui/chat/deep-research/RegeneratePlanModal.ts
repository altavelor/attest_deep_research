import { Modal, setIcon, type App, type KeymapEventHandler } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import {
  MAX_RESEARCH_TEXT_CHARS,
  RESEARCH_PRESETS,
  presetFitsBudget,
  type ResearchBudgetState,
  type ResearchPreset,
} from "@core/research/deepResearch";
import { researchDepthDescription } from "./researchDepthText";

interface RegeneratePlanModalOptions {
  t: Translate;
  direction: TextDirection;
  draft: string;
  preset: ResearchPreset;
  budget: ResearchBudgetState | null;
  replan: boolean;
  onDraft(draft: string): void;
  onConfirm(instruction: string | null, preset: ResearchPreset): boolean;
  onClose(): void;
}

let nextDepthGroup = 0;

/** Confirms a depth and optional instruction for replacing the displayed plan. */
export class RegeneratePlanModal extends Modal {
  private readonly listeners = new AbortController();
  private shortcut: KeymapEventHandler | null = null;

  constructor(
    app: App,
    private readonly options: RegeneratePlanModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.listeners.signal.aborted) return;
    const { t } = this.options;
    this.modalEl.addClass("attest-regenerate-plan-modal");
    this.modalEl.setAttr("dir", this.options.direction);
    this.setTitle(t("chat.deepResearch.regenerate.title"));
    this.contentEl.addClass("attest-regenerate-plan");
    this.contentEl.createDiv({
      cls: "attest-regenerate-plan__text",
      text: t(
        this.options.replan
          ? "chat.deepResearch.depth.replanText"
          : "chat.deepResearch.regenerate.text",
      ),
    });
    const placeholder = t("chat.deepResearch.regenerate.placeholder");
    const field = this.contentEl.createEl("textarea", {
      cls: "attest-regenerate-plan__instruction",
      attr: {
        rows: "4",
        maxlength: String(MAX_RESEARCH_TEXT_CHARS),
        placeholder,
        "aria-label": placeholder,
      },
    });
    field.value = this.options.draft;
    const depth = renderDepthOptions(this.contentEl, this.options, this.listeners.signal);
    const actions = this.contentEl.createDiv({ cls: "attest-regenerate-plan__actions" });
    const cancel = actions.createEl("button", {
      text: t("chat.deepResearch.regenerate.cancel"),
      attr: { type: "button" },
    });
    const confirm = actions.createEl("button", {
      cls: "mod-cta",
      text: t("chat.deepResearch.regenerate.confirm"),
      attr: { type: "button" },
    });

    confirm.disabled = depth.selected() === undefined;
    const confirmPlan = (): void => {
      const preset = depth.selected();
      if (confirm.disabled || preset === undefined) return;
      const draft = field.value.slice(0, MAX_RESEARCH_TEXT_CHARS);
      this.options.onDraft(draft);
      if (this.options.onConfirm(draft.trim() || null, preset)) {
        this.close();
        return;
      }
      confirm.disabled = true;
      const error = this.contentEl.createDiv({
        cls: "attest-regenerate-plan__error",
        text: t("chat.deepResearch.regenerate.changed"),
        attr: { role: "alert" },
      });
      actions.before(error);
    };
    const listenerOptions = { signal: this.listeners.signal };
    field.addEventListener(
      "input",
      () => this.options.onDraft(field.value.slice(0, MAX_RESEARCH_TEXT_CHARS)),
      listenerOptions,
    );
    cancel.addEventListener("click", () => this.close(), listenerOptions);
    confirm.addEventListener("click", confirmPlan, listenerOptions);
    this.shortcut = this.scope.register(["Mod"], "Enter", (event) => {
      if (event.isComposing) return;
      confirmPlan();
      return false;
    });
    field.focus();
  }

  onClose(): void {
    if (this.shortcut) this.scope.unregister(this.shortcut);
    this.shortcut = null;
    this.listeners.abort();
    this.contentEl.empty();
    this.options.onClose();
  }
}

/** Renders the available depth presets and selects the nearest permitted depth. */
function renderDepthOptions(
  parent: HTMLElement,
  { t, preset, budget }: RegeneratePlanModalOptions,
  signal: AbortSignal,
): { selected(): ResearchPreset | undefined } {
  const allowed = RESEARCH_PRESETS.filter((value) => presetFitsBudget(budget, value));
  const presetIndex = RESEARCH_PRESETS.indexOf(preset);
  let selected = RESEARCH_PRESETS.slice(presetIndex).find((value) => allowed.includes(value));
  const fieldset = parent.createEl("fieldset", { cls: "attest-regenerate-plan__depth" });
  fieldset.createEl("legend", { text: t("chat.deepResearch.depth.label") });
  const segments = fieldset.createDiv({ cls: "attest-regenerate-plan__segments" });
  const name = `attest-research-depth-${++nextDepthGroup}`;
  const description = fieldset.createDiv({
    cls: "attest-regenerate-plan__text",
    attr: { "aria-live": "polite" },
  });
  const describe = (): void => {
    description.setText(
      selected ? researchDepthDescription(t, selected) : t("chat.deepResearch.depth.noneFits"),
    );
  };
  for (const value of RESEARCH_PRESETS) {
    const label = segments.createEl("label");
    const text = t(`chat.deepResearch.depth.name.${value}`);
    const input = label.createEl("input", { type: "radio", attr: { name, value } });
    const segment = label.createSpan({ text });
    const check = segment.createSpan({
      cls: "attest-regenerate-plan__selected",
      attr: { "aria-hidden": "true" },
    });
    setIcon(check, "check");
    input.disabled = !allowed.includes(value);
    input.checked = value === selected;
    input.addEventListener(
      "change",
      () => {
        if (input.disabled || !input.checked) return;
        selected = value;
        describe();
      },
      { signal },
    );
    if (input.disabled) {
      const reasonId = `${name}-${value}-reason`;
      input.setAttribute("aria-describedby", reasonId);
      fieldset.createDiv({
        cls: "attest-regenerate-plan__unavailable",
        text: t("chat.deepResearch.depth.unavailable", { name: text }),
        attr: { id: reasonId },
      });
    }
  }
  describe();
  return { selected: () => selected };
}
