import type { Translate } from "@adapters/i18n";
import { ChatDiagnosticReport, RepeatedProblem } from "../../report/chat/types";
import { reportCss } from "../css";
import { emitDom } from "../emitDom";
import { emitHtml, escapeHtml } from "../emitHtml";
import { BadgeVariant, badge, card, muted } from "../primitives";
import { ReportNode, compact, el } from "../tree";
import { systemPromptNodes } from "./prompt";
import { contextLines, emptyChatNode, statsTiles, turnRanges } from "./stats";
import { streamNodes } from "./stream";

const SEVERITY_VARIANT: Record<RepeatedProblem["severity"], BadgeVariant> = {
  error: "danger",
  warning: "warning",
  info: "neutral",
};

/** Builds the readable tree of a chat report: header with statistics, the repeated problems, the system prompts and the stream. */
export function chatReportNodes(report: ChatDiagnosticReport, t?: Translate): ReportNode[] {
  return compact([
    el(
      "main",
      "dr-layout dr-chat",
      el(
        "header",
        "dr-header",
        el("p", "dr-eyebrow", `Attest chat diagnostic report · v${report.schemaVersion}`),
        el("p", "dr-question", report.title),
        statsTiles(report.stats),
        ...contextLines(report),
      ),
      repeatedCard(report.repeated),
      ...systemPromptNodes(report.systemPrompts),
      report.stream.length === 0
        ? emptyChatNode()
        : el("div", "dr-stream", ...streamNodes(report.stream, t)),
    ),
  ]);
}

function repeatedCard(repeated: readonly RepeatedProblem[]): ReportNode | null {
  return card(
    "Repeated across turns",
    repeated.map((problem) =>
      el(
        "div",
        "dr-repeat",
        badge(problem.severity, SEVERITY_VARIANT[problem.severity]),
        el("span", "dr-repeat-title", problem.title),
        muted(`${problem.turns.length > 1 ? "Turns" : "Turn"} ${turnRanges(problem.turns)}`),
      ),
    ),
  );
}

/** Draws the chat report into the container; each turn's flow is drawn when the turn is first opened. */
export function renderChatReport(
  container: HTMLElement,
  report: ChatDiagnosticReport,
  t?: Translate,
): void {
  container.empty();
  const root = container.createDiv({ cls: "dr-root" });
  emitDom(root, chatReportNodes(report, t));
}

/** Builds the downloadable document of a chat report, with every flow drawn under its closed turn. */
export function renderChatHtmlDocument(report: ChatDiagnosticReport, t?: Translate): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Diagnostic report · Chat “${escapeHtml(report.title)}”</title>
<style>${reportCss}
body{margin:0}</style>
</head>
<body><div class="dr-root dr-auto">${emitHtml(chatReportNodes(report, t))}</div></body>
</html>`;
}
