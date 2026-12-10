import { App, Modal, setIcon } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type { ChatDisplayMessage } from "@core/conversation";
import type { ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import type { TextDirection } from "@core/i18n";
import { copyToClipboard } from "../shared/clipboard";
import { browserDownloadEnvironment, downloadDiagnosticHtml } from "./download";
import { buildChatDiagnosticReport } from "./report/chat/build";
import type { ChatDiagnosticReport } from "./report/chat/types";
import { renderChatHtmlDocument, renderChatReport } from "./view/chat/render";

export interface ChatReportSource {
  title(): string;
  messages(): readonly ChatDisplayMessage[];
  journal(): ChatDiagnosticJournal | undefined;
  running(): boolean;
}

export const CHAT_REPORT_FAILURE = "The chat report could not be built.";

/** Shows the diagnostic report of a whole chat with a Readable and a Raw view; Refresh rebuilds it from the live chat. */
export class ChatReportModal extends Modal {
  private report: ChatDiagnosticReport | null = null;
  private rawJson: string | null = null;
  private rawVisible = false;
  private readablePanel!: HTMLElement;
  private rawPanel!: HTMLElement;
  private downloadButton!: HTMLButtonElement;
  private refreshButton!: HTMLButtonElement;
  private readableButton!: HTMLButtonElement;
  private rawButton!: HTMLButtonElement;

  constructor(
    app: App,
    private readonly source: ChatReportSource,
    private readonly t: Translate,
    private readonly getDirection?: () => TextDirection,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.setAttr("dir", this.getDirection?.() ?? "ltr");
    this.modalEl.addClass("attest-chat__diagnostic-modal");
    this.contentEl.empty();
    this.contentEl.addClass("attest-chat__diagnostic-modal-content");
    this.buildToolbar();
    this.readablePanel = this.contentEl.createDiv({ cls: "attest-chat__diagnostic-readable" });
    this.rawPanel = this.contentEl.createEl("pre", { cls: "attest-chat__diagnostic-modal-report" });
    this.rawPanel.hidden = true;
    this.refresh();
  }

  onClose(): void {
    this.contentEl.empty();
    this.modalEl.removeClass("attest-chat__diagnostic-modal");
  }

  private buildToolbar(): void {
    const toolbar = this.modalEl.createDiv({ cls: "attest-chat__diagnostic-modal-toolbar" });
    const modeSwitch = toolbar.createDiv({
      cls: "attest-chat__diagnostic-mode-switch",
      attr: { role: "group", "aria-label": "Diagnostic report view" },
    });
    this.readableButton = modeSwitch.createEl("button", {
      text: "Readable",
      cls: "is-active",
      attr: { type: "button", "aria-pressed": "true" },
    });
    this.rawButton = modeSwitch.createEl("button", {
      text: "Raw",
      attr: { type: "button", "aria-pressed": "false" },
    });
    this.readableButton.addEventListener("click", () => this.selectMode(false));
    this.rawButton.addEventListener("click", () => this.selectMode(true));
    this.refreshButton = this.iconButton(toolbar, "refresh-cw", "Refresh report", () =>
      this.refresh(),
    );
    this.iconButton(toolbar, "copy", "Copy raw report", () => {
      void copyToClipboard(this.rawText(), this.t);
    });
    this.downloadButton = this.iconButton(toolbar, "download", "Download readable HTML", () =>
      this.download(),
    );
    const closeButton = this.modalEl.querySelector(".modal-close-button");
    if (closeButton) this.modalEl.insertBefore(toolbar, closeButton);
  }

  private iconButton(
    toolbar: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = toolbar.createEl("button", {
      attr: { type: "button", "aria-label": label, title: label },
    });
    setIcon(button, icon);
    button.addEventListener("click", onClick);
    return button;
  }

  private refresh(): void {
    const scrollTop = this.readablePanel.scrollTop;
    this.rawJson = null;
    this.report = this.build();
    if (this.report && !this.draw(this.report)) this.report = null;
    if (!this.report) this.drawFailure();
    this.downloadButton.disabled = this.report === null;
    this.refreshButton.disabled = this.report === null;
    this.setTitle(
      this.report ? `Diagnostic report · Chat “${this.report.title}”` : "Diagnostic report",
    );
    this.readablePanel.scrollTop = scrollTop;
    if (this.rawVisible) this.rawPanel.textContent = this.rawText();
  }

  private build(): ChatDiagnosticReport | null {
    try {
      return buildChatDiagnosticReport({
        title: this.source.title(),
        messages: this.source.messages(),
        journal: this.source.journal(),
        running: this.source.running(),
      });
    } catch {
      return null;
    }
  }

  private draw(report: ChatDiagnosticReport): boolean {
    try {
      renderChatReport(this.readablePanel, report, this.t);
      return true;
    } catch {
      return false;
    }
  }

  private drawFailure(): void {
    this.readablePanel.empty();
    this.readablePanel.createEl("p", { text: CHAT_REPORT_FAILURE });
  }

  private rawText(): string {
    this.rawJson ??= JSON.stringify(this.report ?? { error: CHAT_REPORT_FAILURE }, null, 2);
    return this.rawJson;
  }

  private selectMode(raw: boolean): void {
    this.rawVisible = raw;
    this.readablePanel.hidden = raw;
    this.rawPanel.hidden = !raw;
    if (raw) this.rawPanel.textContent = this.rawText();
    this.readableButton.toggleClass("is-active", !raw);
    this.rawButton.toggleClass("is-active", raw);
    this.readableButton.setAttribute("aria-pressed", String(!raw));
    this.rawButton.setAttribute("aria-pressed", String(raw));
  }

  private download(): void {
    if (!this.report) return;
    downloadDiagnosticHtml(
      renderChatHtmlDocument(this.report, this.t),
      undefined,
      browserDownloadEnvironment(this.contentEl.ownerDocument),
    );
  }
}
