import { Modal, type App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { RollbackPreview } from "@application/use-cases/chat";
import type { TextDirection } from "@core/i18n";

export interface RollbackLastTurnModalOptions {
  t: Translate;
  direction: TextDirection;
  preview: RollbackPreview;
  onConfirm: () => void;
}

/** Asks the user to confirm the removal of the last turn and lists what goes with it. */
export class RollbackLastTurnModal extends Modal {
  private readonly listeners = new AbortController();

  constructor(
    app: App,
    private readonly options: RollbackLastTurnModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.listeners.signal.aborted) return;
    const { t, preview } = this.options;
    this.modalEl.setAttr("dir", this.options.direction);
    this.setTitle(t("chat.rollback.title"));
    this.contentEl.createEl("p", { text: t("chat.rollback.text") });
    const list = this.contentEl.createEl("ul");
    for (const key of ["messages", "webPages", "subAgentSessions"] as const) {
      const count = preview.counts[key];
      if (count > 0) list.createEl("li", { text: t(`chat.rollback.${key}`, { count }) });
    }
    this.contentEl.createEl("p", { text: t("chat.rollback.note") });
    const actions = this.contentEl.createDiv({ cls: "attest-confirm-modal__actions" });
    const cancel = actions.createEl("button", {
      text: t("common.cancel"),
      attr: { type: "button" },
    });
    const confirm = actions.createEl("button", {
      cls: "mod-warning",
      text: t("chat.rollback.confirm"),
      attr: { type: "button" },
    });
    const listenerOptions = { signal: this.listeners.signal };
    cancel.addEventListener("click", () => this.close(), listenerOptions);
    confirm.addEventListener(
      "click",
      () => {
        this.close();
        this.options.onConfirm();
      },
      listenerOptions,
    );
    cancel.focus();
  }

  onClose(): void {
    this.listeners.abort();
    this.contentEl.empty();
  }
}
