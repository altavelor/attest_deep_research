import { Notice } from "obsidian";

import { chartDataTable, type ChartArtifact } from "@core/media";
import { literalMarkdown } from "@core/research/deepResearch";
import type { Translate } from "@adapters/i18n";
import { chartImage } from "./chartImage";

/** Puts the chart on the clipboard as a picture, or as its data table when that is refused. */
export async function copyChart(
  svg: SVGSVGElement,
  chart: ChartArtifact,
  t: Translate,
): Promise<void> {
  try {
    const picture = chartImage(svg, chart.title);
    picture.catch(() => undefined);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]);
    new Notice(t("chat.artifact.chart.copied"));
  } catch {
    try {
      await navigator.clipboard.writeText(chartDataTable(chart, literalMarkdown));
      new Notice(t("chat.artifact.chart.copiedTable"));
    } catch {
      new Notice(t("chat.artifact.chart.copyFailed"));
    }
  }
}
