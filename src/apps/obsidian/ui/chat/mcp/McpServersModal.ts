import { Modal, Platform, type App } from "obsidian";

import { ModalResizeController } from "@apps/obsidian/ui/chat/sub-agents";
import { McpServersController, type McpServersControllerOptions } from "./McpServersController";

const MODAL_SIZE_STORAGE_KEY = "attest-mcp-servers-modal-size";

export type McpServersModalOptions = Omit<McpServersControllerOptions, "requestClose"> & {
  direction: "ltr" | "rtl";
  onClosed(): void;
};

/** Obsidian modal shell of the chat MCP servers; the controller owns its content and subscription. */
export class McpServersModal extends Modal {
  readonly controller: McpServersController;
  private resizer: ModalResizeController | null = null;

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
    if (!Platform.isMobile) {
      const { t } = this.modalOptions;
      this.resizer = new ModalResizeController(this.modalEl, this.app, t, MODAL_SIZE_STORAGE_KEY);
      this.resizer.attach();
    }
    this.controller.mount(this.contentEl);
  }

  onClose(): void {
    this.resizer?.dispose();
    this.resizer = null;
    this.controller.dispose();
    this.contentEl.empty();
    this.modalOptions.onClosed();
  }
}
