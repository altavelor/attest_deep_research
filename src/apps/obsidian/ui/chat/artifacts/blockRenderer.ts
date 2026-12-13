import { Notice } from "obsidian";

import {
  artifactMarkdown,
  type ChartArtifact,
  type MetricsArtifact,
  type TableArtifact,
  type TimelineArtifact,
} from "@core/media";
import { copyToClipboard } from "@apps/obsidian/ui/shared/clipboard";
import { renderChartArtifact } from "./chartRenderer";
import { renderMetrics } from "./metricsBlock";
import type { ArtifactRenderOptions } from "./renderOptions";
import { renderTable } from "./tableBlock";
import { renderTimeline } from "./timelineBlock";

type Block = ChartArtifact | MetricsArtifact | TimelineArtifact | TableArtifact;

/**
 * Draws a metrics, timeline or table block in its frame of title, body, sources and Copy.
 * A chart keeps its own frame and only gains the calculation and the sources.
 */
export function renderBlockArtifact(
  containerEl: HTMLElement,
  block: Block,
  options: ArtifactRenderOptions,
): void {
  if (block.type === "chart") {
    const chart = renderChartArtifact(containerEl, block, options);
    renderCalculation(chart, block, options);
    renderCitationChips(chart, block.citationIds, options);
    return;
  }
  const figure = containerEl.createEl("figure", { cls: "attest-artifact attest-block" });
  figure.createEl("figcaption", { cls: "attest-artifact__title", text: block.title });
  if (block.subtitle) {
    figure.createDiv({ cls: "attest-artifact__subtitle", text: block.subtitle });
  }
  switch (block.type) {
    case "metrics":
      renderMetrics(figure, block, options);
      break;
    case "timeline":
      renderTimeline(figure, block, options);
      break;
    case "table":
      renderTable(figure, block, options);
      break;
  }
  renderCalculation(figure, block, options);
  const footer = figure.createDiv({ cls: "attest-block__footer" });
  renderCitationChips(footer, block.citationIds, options);
  const copy = footer.createEl("button", {
    cls: "attest-block__copy",
    text: options.t("chat.artifact.block.copy"),
    type: "button",
  });
  copy.addEventListener("click", () => {
    void copyToClipboard(artifactMarkdown(block), options.t).catch(() => {
      new Notice(options.t("chat.artifact.block.copyFailed"));
    });
  });
}

function renderCalculation(
  containerEl: HTMLElement,
  block: Block,
  options: ArtifactRenderOptions,
): void {
  if (block.type === "timeline" || !block.calculation) return;
  const details = containerEl.createEl("details", { cls: "attest-block__calculation" });
  details.createEl("summary", { text: options.t("chat.artifact.block.calculation") });
  for (const line of block.calculation.lines) {
    details.createDiv({ cls: "attest-block__calculation-line", text: line });
  }
  renderCitationChips(details, block.citationIds, options);
}

/** Draws one chip per known source, numbered like the inline citation anchors. */
function renderCitationChips(
  containerEl: HTMLElement,
  citationIds: readonly string[] = [],
  options: ArtifactRenderOptions,
): void {
  const refs = new Set(citationIds.flatMap((id) => options.citation(id) ?? []));
  if (refs.size === 0) return;
  const row = containerEl.createDiv({ cls: "attest-block__citations" });
  for (const ref of refs) {
    const chip = row.createEl("button", {
      cls: "attest-chat__citation-anchor attest-block__chip",
      text: `[${ref.number}]`,
      type: "button",
      attr: {
        "aria-label": options.t("chat.citation.openSource", { number: ref.number }),
        "data-citation-key": ref.key,
      },
    });
    chip.addEventListener("click", () => options.openCitation(ref));
  }
}
