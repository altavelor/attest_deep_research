import { Modal, type App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";

interface DeleteAllChatsModalOptions {
  t: Translate;
  direction: TextDirection;
  onConfirm(): void;
}

/** Asks the user to confirm the permanent deletion of every saved chat. */
export class DeleteAllChatsModal extends Modal {
  private readonly listeners = new AbortController();

  constructor(
    app: App,
    private readonly options: DeleteAllChatsModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.listeners.signal.aborted) return;
    const { t } = this.options;
    this.modalEl.setAttr("dir", this.options.direction);
    this.setTitle(t("settings.advanced.deleteChats.confirmTitle"));
    this.contentEl.createEl("p", { text: t("settings.advanced.deleteChats.confirmText") });
    const actions = this.contentEl.createDiv({ cls: "attest-confirm-modal__actions" });
    const cancel = actions.createEl("button", {
      text: t("common.cancel"),
      attr: { type: "button" },
    });
    const confirm = actions.createEl("button", {
      cls: "mod-warning",
      text: t("settings.advanced.deleteChats.confirm"),
      attr: { type: "button" },
    });
    const listenerOptions = { signal: this.listeners.signal };
    cancel.addEventListener("click", () => this.close(), listenerOptions);
    confirm.addEventListener(
      "click",
      () => {
        this.options.onConfirm();
        this.close();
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
