import { App, Modal, setIcon } from "obsidian";

import { ContextDiagnostics } from "@core/diagnostics";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { copyToClipboard } from "../shared/clipboard";
import { ChatReportModal, ChatReportSource } from "./chatModal";
import { buildDiagnosticReportV3 } from "./report/build";
import type { DiagnosticReportV3 } from "./report/types";
import { browserDownloadEnvironment, downloadDiagnosticHtml } from "./download";
import { renderDiagnosticHtmlDocument, renderReport } from "./view/render";

export class DiagnosticReportModalController {
  private modal: Modal | null = null;

  constructor(
    private readonly app: App,
    private readonly t: Translate,
    private readonly getDirection?: () => TextDirection,
  ) {}

  open(diagnostics: ContextDiagnostics): void {
    this.close();
    this.modal = new DiagnosticReportModal(this.app, diagnostics, this.t, this.getDirection);
    this.modal.open();
  }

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

const REPORT_FAILURE = "The diagnostic report could not be built for this saved run.";

function tryBuildReport(diagnostics: ContextDiagnostics): DiagnosticReportV3 | null {
  try {
    return buildDiagnosticReportV3(diagnostics);
  } catch {
    return null;
  }
}

function tryRenderReport(
  container: HTMLElement,
  report: DiagnosticReportV3,
  t: Translate,
): boolean {
  try {
    renderReport(container, report, t);
    return true;
  } catch {
    return false;
  }
}

class DiagnosticReportModal extends Modal {
  constructor(
    app: App,
    private readonly diagnostics: ContextDiagnostics,
    private readonly t: Translate,
    private readonly getDirection?: () => TextDirection,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.setAttr("dir", this.getDirection?.() ?? "ltr");
    const report = tryBuildReport(this.diagnostics);
    const rawJson = JSON.stringify(report ?? { error: REPORT_FAILURE }, null, 2);
    this.modalEl.addClass("attest-chat__diagnostic-modal");
    this.setTitle("Diagnostic report");
    this.contentEl.empty();
    this.contentEl.addClass("attest-chat__diagnostic-modal-content");

    const toolbar = this.modalEl.createDiv({ cls: "attest-chat__diagnostic-modal-toolbar" });
    const modeSwitch = toolbar.createDiv({
      cls: "attest-chat__diagnostic-mode-switch",
      attr: { role: "group", "aria-label": "Diagnostic report view" },
    });
    const readableButton = modeSwitch.createEl("button", {
      text: "Readable",
      cls: "is-active",
      attr: { type: "button", "aria-pressed": "true" },
    });
    const rawButton = modeSwitch.createEl("button", {
      text: "Raw",
      attr: { type: "button", "aria-pressed": "false" },
    });
    const copyButton = toolbar.createEl("button", {
      attr: {
        type: "button",
        "aria-label": "Copy raw report",
        title: "Copy raw report",
      },
    });
    setIcon(copyButton, "copy");
    copyButton.addEventListener("click", () => {
      void copyToClipboard(rawJson, this.t);
    });
    const downloadButton = toolbar.createEl("button", {
      attr: {
        type: "button",
        "aria-label": "Download readable HTML",
        title: "Download readable HTML",
      },
    });
    setIcon(downloadButton, "download");
    downloadButton.addEventListener("click", () => {
      if (!report) return;
      downloadDiagnosticHtml(
        renderDiagnosticHtmlDocument(report, this.t),
        report.stats.runId || undefined,
        browserDownloadEnvironment(this.contentEl.ownerDocument),
      );
    });

    const closeButton = this.modalEl.querySelector(".modal-close-button");
    if (closeButton) {
      this.modalEl.insertBefore(toolbar, closeButton);
    }

    const readablePanel = this.contentEl.createDiv({
      cls: "attest-chat__diagnostic-readable",
    });
    const readable = report !== null && tryRenderReport(readablePanel, report, this.t);
    if (!readable) {
      readablePanel.empty();
      readablePanel.createEl("p", {
        text: "The readable report could not be drawn for this saved run.",
      });
      downloadButton.disabled = true;
    }
    const rawPanel = this.contentEl.createEl("pre", {
      cls: "attest-chat__diagnostic-modal-report",
      text: rawJson,
    });
    rawPanel.hidden = true;
    let readableScrollTop = 0;
    let rawScrollTop = 0;
    const selectMode = (mode: "readable" | "raw") => {
      if (mode === "readable") {
        rawScrollTop = rawPanel.scrollTop;
        rawPanel.hidden = true;
        readablePanel.hidden = false;
        readablePanel.scrollTop = readableScrollTop;
      } else {
        readableScrollTop = readablePanel.scrollTop;
        readablePanel.hidden = true;
        rawPanel.hidden = false;
        rawPanel.scrollTop = rawScrollTop;
      }
      readableButton.toggleClass("is-active", mode === "readable");
      rawButton.toggleClass("is-active", mode === "raw");
      readableButton.setAttribute("aria-pressed", String(mode === "readable"));
      rawButton.setAttribute("aria-pressed", String(mode === "raw"));
    };
    readableButton.addEventListener("click", () => selectMode("readable"));
    rawButton.addEventListener("click", () => selectMode("raw"));
  }

  onClose(): void {
    this.contentEl.empty();
    this.modalEl.removeClass("attest-chat__diagnostic-modal");
  }
}
