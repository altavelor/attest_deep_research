import type { TableArtifact } from "@core/media";
import { formatBlockNumber, renderMagnitudeBar } from "./blockPrimitives";
import type { ArtifactRenderOptions } from "./renderOptions";

const BAR_SPREAD = 1.5;

/** Draws a table with right-aligned numeric columns and, for a spread-out column, bars from zero. */
export function renderTable(
  containerEl: HTMLElement,
  table: TableArtifact,
  { locale, t }: ArtifactRenderOptions,
): void {
  const box = containerEl.createDiv({ cls: "attest-block__table-box" });
  const element = box.createEl("table", { cls: "attest-block__table" });
  const head = element.createEl("thead").createEl("tr");
  for (const column of table.columns) {
    const cell = head.createEl("th", { text: column.label, attr: { scope: "col" } });
    cell.toggleClass("is-numeric", column.numeric === true);
  }
  const largest = barScale(table);
  const body = element.createEl("tbody");
  for (const row of table.rows) {
    const tr = body.createEl("tr");
    row.forEach((value, index) => {
      const numeric = table.columns[index]!.numeric === true;
      const cell = tr.createEl("td");
      cell.toggleClass("is-numeric", numeric);
      const text =
        typeof value === "number"
          ? numeric
            ? formatBlockNumber(value, locale)
            : String(value)
          : value.trim() || t("chat.artifact.block.noData");
      if (index !== table.barColumn || largest === null || typeof value !== "number") {
        cell.setText(text);
        return;
      }
      const measure = cell.createDiv({ cls: "attest-block__measure" });
      renderMagnitudeBar(measure, value / largest);
      measure.createSpan({ text });
    });
  }
}

/** The value the bars are measured against, or null when the column is too even or goes negative. */
function barScale({ rows, barColumn }: TableArtifact): number | null {
  if (barColumn === undefined) return null;
  const values = rows.flatMap((row) => {
    const value = row[barColumn];
    return typeof value === "number" ? [value] : [];
  });
  const smallest = Math.min(...values);
  const largest = Math.max(...values);
  return smallest >= 0 && largest > 0 && largest >= smallest * BAR_SPREAD ? largest : null;
}
