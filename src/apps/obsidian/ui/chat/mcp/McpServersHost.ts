import type { App } from "obsidian";

import type { McpServersControllerOptions } from "./McpServersController";
import { McpServersModal } from "./McpServersModal";

export type McpServersHostOptions = Omit<McpServersControllerOptions, "requestClose"> & {
  app: App;
  getDirection: () => "ltr" | "rtl";
  restoreFocus: () => void;
};

/**
 * Binds the single MCP window of a chat view to the chat it displays. Switching or
 * deleting that chat closes the window, and a settings change that leaves no
 * servers closes it too.
 */
export class McpServersHost {
  private boundChat: string | null = null;
  private modal: { chatSessionId: string; modal: McpServersModal } | null = null;

  constructor(private readonly options: McpServersHostOptions) {}

  select(chatSessionId: string): void {
    if (this.boundChat !== chatSessionId) this.closeModal();
    this.boundChat = chatSessionId;
  }

  open(): void {
    const chatSessionId = this.boundChat;
    if (chatSessionId === null || this.modal) return;
    const { app, getDirection, restoreFocus, ...controllerOptions } = this.options;
    const modal = new McpServersModal(app, {
      ...controllerOptions,
      direction: getDirection(),
      onClosed: () => {
        if (this.modal?.modal !== modal) return;
        this.modal = null;
        restoreFocus();
      },
    });
    this.modal = { chatSessionId, modal };
    modal.open();
  }

  refresh(): void {
    const current = this.modal;
    if (!current) return;
    if (this.options.getServers().length === 0) {
      this.closeModal();
      return;
    }
    current.modal.controller.render();
  }

  closeForChat(chatSessionId: string): void {
    if (this.modal?.chatSessionId === chatSessionId) this.closeModal();
  }

  dispose(): void {
    this.closeModal();
    this.boundChat = null;
  }

  private closeModal(): void {
    const current = this.modal;
    this.modal = null;
    current?.modal.close();
  }
}
