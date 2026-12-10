import { Modal, type App } from "obsidian";

import { McpServersController, type McpServersControllerOptions } from "./McpServersController";

export type McpServersModalOptions = Omit<McpServersControllerOptions, "requestClose"> & {
  direction: "ltr" | "rtl";
  onClosed(): void;
};

/** Obsidian modal shell of the chat MCP servers; the controller owns its content and subscription. */
export class McpServersModal extends Modal {
  readonly controller: McpServersController;

  constructor(
    app: App,
    private readonly modalOptions: McpServersModalOptions,
  ) {
    super(app);
    this.controller = new McpServersController({
      ...modalOptions,
      requestClose: () => this.close(),
    });
  }

  onOpen(): void {
    this.modalEl.setAttr("dir", this.modalOptions.direction);
    this.modalEl.addClass("attest-mcp-modal");
    this.titleEl.setText(this.modalOptions.t("mcp.chatModal.title"));
    this.controller.mount(this.contentEl);
  }

  onClose(): void {
    this.controller.dispose();
    this.contentEl.empty();
    this.modalOptions.onClosed();
  }
}
