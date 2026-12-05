import type { Translate } from "@adapters/i18n";
import { ContextDiagnostics } from "@core/diagnostics";
import { buildDiagnosticReportV3 } from "../report/build";
import { DiagnosticReportV3 } from "../report/types";
import { reportCss } from "./css";
import { emitDom } from "./emitDom";
import { emitHtml, escapeHtml } from "./emitHtml";
import { reportSections } from "./sectionList";
import { navFromSections } from "./sections/nav";
import { headerNode } from "./sections/header";
import { ReportNode, compact, el } from "./tree";

const SECTION_LINK = 'a[href^="#dr-"]';

export function reportNodes(report: DiagnosticReportV3, t?: Translate): ReportNode[] {
  const sections = reportSections(report, t);
  return compact([
    navFromSections(sections),
    el("main", "dr-layout", headerNode(report), ...sections.map((section) => section.node)),
  ]);
}

/** Draws the report into the container and scrolls to in-report sections on link clicks without touching the page hash. */
export function renderReport(
  container: HTMLElement,
  report: DiagnosticReportV3,
  t?: Translate,
): void {
  container.empty();
  const root = container.createDiv({ cls: "dr-root" });
  emitDom(root, reportNodes(report, t));
  root.addEventListener("click", (event) => scrollToSection(root, event));
}

function scrollToSection(root: HTMLElement, event: MouseEvent): void {
  const target = event.target as Element | null;
  const link = target?.closest?.(SECTION_LINK);
  const id = link?.getAttribute("href")?.slice(1);
  if (!id) return;
  event.preventDefault();
  const section = Array.from(root.querySelectorAll("[id]")).find((element) => element.id === id);
  section?.scrollIntoView({ block: "start" });
}

export function formatDiagnosticReportHtml(diagnostics: ContextDiagnostics): string {
  return renderDiagnosticHtmlDocument(buildDiagnosticReportV3(diagnostics));
}

export function renderDiagnosticHtmlDocument(report: DiagnosticReportV3, t?: Translate): string {
  const title = `Diagnostic report · ${escapeHtml(report.stats.runId || "unknown")}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${reportCss}
body{margin:0}</style>
</head>
<body><div class="dr-root dr-auto">${emitHtml(reportNodes(report, t))}</div></body>
</html>`;
}
