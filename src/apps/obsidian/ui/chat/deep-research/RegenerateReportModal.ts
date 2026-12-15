import { Modal, type App, type KeymapEventHandler } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { MAX_RESEARCH_TEXT_CHARS } from "@core/research/deepResearch";

interface RegenerateReportModalOptions {
  t: Translate;
  direction: TextDirection;
  onConfirm(instruction: string | null): void;
}

/** Asks for an optional instruction before the report of a finished research is written again. */
export class RegenerateReportModal extends Modal {
  private readonly listeners = new AbortController();
  private shortcut: KeymapEventHandler | null = null;

  constructor(
    app: App,
    private readonly options: RegenerateReportModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.listeners.signal.aborted) return;
    const { t } = this.options;
    this.modalEl.addClass("attest-regenerate-plan-modal");
    this.modalEl.setAttr("dir", this.options.direction);
    this.setTitle(t("chat.deepResearch.regenerateReport.title"));
    this.contentEl.addClass("attest-regenerate-plan");
    this.contentEl.createDiv({
      cls: "attest-regenerate-plan__text",
      text: t("chat.deepResearch.regenerateReport.text"),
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
    const actions = this.contentEl.createDiv({ cls: "attest-regenerate-plan__actions" });
    const cancel = actions.createEl("button", {
      text: t("chat.deepResearch.regenerate.cancel"),
      attr: { type: "button" },
    });
    const confirm = actions.createEl("button", {
      cls: "mod-cta",
      text: t("chat.deepResearch.regenerateReport.confirm"),
      attr: { type: "button" },
    });
    const send = (): void => {
      this.options.onConfirm(field.value.slice(0, MAX_RESEARCH_TEXT_CHARS).trim() || null);
      this.close();
    };
    const listenerOptions = { signal: this.listeners.signal };
    cancel.addEventListener("click", () => this.close(), listenerOptions);
    confirm.addEventListener("click", send, listenerOptions);
    this.shortcut = this.scope.register(["Mod"], "Enter", (event) => {
      if (event.isComposing) return;
      send();
      return false;
    });
    field.focus();
  }

  onClose(): void {
    if (this.shortcut) this.scope.unregister(this.shortcut);
    this.shortcut = null;
    this.listeners.abort();
    this.contentEl.empty();
  }
}
