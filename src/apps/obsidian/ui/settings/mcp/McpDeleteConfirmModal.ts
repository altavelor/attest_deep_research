import { App, Modal } from "obsidian";

import type { TextDirection } from "@core/i18n";
import type { Translate } from "@adapters/i18n";
import { renderModalActions } from "../shared";

export interface McpDeleteConfirmModalOptions {
  t: Translate;
  getDirection?(): TextDirection;
  name: string;
  onConfirm(): Promise<void>;
}

/** Asks the user to confirm deleting the named MCP server before anything is removed. */
export class McpDeleteConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly options: McpDeleteConfirmModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { t } = this.options;
    this.modalEl.setAttr("dir", this.options.getDirection?.() ?? "ltr");
    this.modalEl.addClass("attest-profile-modal-host");
    this.contentEl.empty();
    this.contentEl.addClass("attest-profile-modal");
    this.contentEl.createEl("p", {
      text: t("mcp.settings.delete.confirm", { name: this.options.name }),
    });
    renderModalActions(this.contentEl, {
      t,
      saveLabel: t("mcp.settings.delete.action"),
      onCancel: () => this.close(),
      onSave: () => void this.confirm(),
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async confirm(): Promise<void> {
    await this.options.onConfirm();
    this.close();
  }
}
