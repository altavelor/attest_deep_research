import { App, Modal } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { ChatReportModal, ChatReportSource } from "./chatModal";

export class DiagnosticReportModalController {
  private modal: Modal | null = null;

  constructor(
    private readonly app: App,
    private readonly t: Translate,
    private readonly getDirection?: () => TextDirection,
  ) {}

  openChat(source: ChatReportSource): void {
    this.close();
    this.modal = new ChatReportModal(this.app, source, this.t, this.getDirection);
    this.modal.open();
  }

  close(): void {
    this.modal?.close();
    this.modal = null;
  }
}
