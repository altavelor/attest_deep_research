import { DiagnosticReportV3 } from "../../report/types";
import { headerMetrics } from "../../report/headerMetrics";
import { BadgeVariant, badge } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ElementNode, el, withAttrs } from "../tree";

/** Draws the always-visible report header: question, status badges, run identity and headline metrics. */
export function headerNode(report: DiagnosticReportV3): ElementNode {
  const { stats, model } = report;
  const statusVariant: BadgeVariant =
    stats.status === "completed" ? "success" : stats.status === "failed" ? "danger" : "neutral";
  const strategyVariant: BadgeVariant =
    model.executionStrategy === "thinking" ? "accent" : "neutral";
  const fallback = report.reasoning.thinkingLoop?.fallbackReason;
  const metrics = headerMetrics(report);

  return withAttrs(
    el(
      "header",
      "dr-header",
      el("p", "dr-eyebrow", `Attest diagnostic report · v${report.schemaVersion}`),
      el(
        "p",
        "dr-question",
        typeof report.question === "string" && report.question
          ? report.question
          : "(no question recorded)",
      ),
      el(
        "div",
        "dr-badges",
        badge(stats.status || "unknown", statusVariant),
        model.executionStrategy && badge(model.executionStrategy, strategyVariant),
        model.name && badge(model.name, "neutral"),
        fallback && badge(`fallback: ${fallback}`, "danger"),
      ),
      stats.runId &&
        el("p", "dr-meta dr-mono", `${stats.runId}${stats.answerId ? ` · ${stats.answerId}` : ""}`),
      metrics.length > 0 &&
        el(
          "div",
          "dr-metrics",
          ...metrics.map((metric) =>
            el(
              "div",
              "dr-metric",
              el("span", undefined, metric.label),
              el("strong", undefined, metric.value),
            ),
          ),
        ),
    ),
    { id: SECTION_IDS.header },
  );
}
