import { literalMarkdown } from "@core/research/deepResearch/literalMarkdown";
import {
  LEADING_BLANK_LINES,
  sanitizeAnswerArtifacts,
  splitArtifactMarkers,
  type AnswerArtifact,
  type ImageGalleryArtifact,
} from "./artifacts";
import type { MetricItem, TableArtifact, TimelineItem } from "./blockTypes";
import { chartDataTable } from "./chartInput";

type DataArtifact = Exclude<AnswerArtifact, ImageGalleryArtifact>;

/**
 * Writes the data of a chart or block as escaped Markdown, with its calculation in a collapsed
 * callout. A gallery has no text form here and yields an empty string.
 */
export function artifactMarkdown(
  artifact: AnswerArtifact,
  chartValue?: (value: number) => string,
): string {
  if (artifact.type === "image-gallery") return "";
  const title = literalMarkdown(artifact.title);
  const lines = "calculation" in artifact ? (artifact.calculation?.lines ?? []) : [];
  return [
    title ? `**${title}**` : "",
    literalMarkdown(artifact.subtitle ?? ""),
    dataMarkdown(artifact, chartValue),
    artifact.type === "chart" ? literalMarkdown(artifact.caption ?? "") : "",
    lines.length > 0
      ? ["> [!note]-", ...lines.map((line) => `> - ${literalMarkdown(line)}`)].join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Puts the data of each chart or block, followed by its footer, where its marker stood and appends
 * those without a marker. Every other marker line is removed, and artifacts that fail validation
 * are ignored.
 */
export function expandArtifactMarkers(
  content: string,
  artifacts: readonly AnswerArtifact[],
  footer: (artifact: AnswerArtifact) => string = () => "",
): string {
  const blocks = (sanitizeAnswerArtifacts(artifacts) ?? []).filter(
    (artifact): artifact is DataArtifact => artifact.type !== "image-gallery",
  );
  const unplaced = new Map<string, DataArtifact>();
  for (const block of blocks) {
    if (!unplaced.has(block.id)) unplaced.set(block.id, block);
  }
  const placed = new Set<DataArtifact>();
  const written = (block: DataArtifact) =>
    [artifactMarkdown(block), footer(block)].filter(Boolean).join("\n\n");
  const { segments, ids } = splitArtifactMarkers(content);
  const parts: string[] = [];
  let text = segments[0]!;
  ids.forEach((id, index) => {
    const rest = segments[index + 1]!.replace(LEADING_BLANK_LINES, "");
    const block = unplaced.get(id);
    if (!block) {
      text += rest;
      return;
    }
    unplaced.delete(id);
    placed.add(block);
    parts.push(text.trimEnd(), written(block));
    text = rest;
  });
  const appended = blocks.filter((block) => !placed.has(block));
  if (placed.size === 0 && appended.length === 0) return text;
  return [...parts, text.trimEnd(), ...appended.map(written)].filter(Boolean).join("\n\n");
}

function dataMarkdown(artifact: DataArtifact, chartValue?: (value: number) => string): string {
  switch (artifact.type) {
    case "chart":
      return chartDataTable(artifact, literalMarkdown, chartValue);
    case "metrics":
      return artifact.items.map(metricLine).join("\n");
    case "timeline":
      return artifact.items.map(eventLine).join("\n");
    case "table":
      return blockTable(artifact);
  }
}

function metricLine(item: MetricItem): string {
  const measured = (value: string, unit: string | undefined) =>
    unit ? `${value} ${literalMarkdown(unit)}` : value;
  const { delta } = item;
  const change = delta
    ? [
        measured(delta.value > 0 ? `+${delta.value}` : String(delta.value), delta.unit),
        literalMarkdown(delta.text ?? ""),
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  return [
    `- ${literalMarkdown(item.label)}: ${measured(String(item.value), item.unit)}`,
    change ? ` (${change})` : "",
    item.note ? ` — ${literalMarkdown(item.note)}` : "",
  ].join("");
}

function eventLine(item: TimelineItem): string {
  const detail = item.detail ? ` — ${literalMarkdown(item.detail)}` : "";
  return `- ${item.at}: ${literalMarkdown(item.title)}${detail}`;
}

function blockTable(table: TableArtifact): string {
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    row(table.columns.map((column) => literalMarkdown(column.label))),
    row(table.columns.map(() => "---")),
    ...table.rows.map((cells) =>
      row(cells.map((cell) => (typeof cell === "number" ? String(cell) : literalMarkdown(cell)))),
    ),
  ].join("\n");
}
