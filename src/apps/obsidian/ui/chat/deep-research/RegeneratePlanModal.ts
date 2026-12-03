import { Modal, type App, type KeymapEventHandler } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { MAX_RESEARCH_TEXT_CHARS } from "@core/research/deepResearch";

interface RegeneratePlanModalOptions {
  t: Translate;
  direction: TextDirection;
  draft: string;
  onDraft(draft: string): void;
  onConfirm(instruction: string | null): boolean;
  onClose(): void;
}

/** Collects an optional instruction and confirms regeneration of the displayed plan. */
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
      text: t("chat.deepResearch.regenerate.text"),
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

    const confirmPlan = (): void => {
      if (confirm.disabled) return;
      const draft = field.value.slice(0, MAX_RESEARCH_TEXT_CHARS);
      this.options.onDraft(draft);
      if (this.options.onConfirm(draft.trim() || null)) {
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
