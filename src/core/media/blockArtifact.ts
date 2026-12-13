import {
  ARTIFACT_LIMITS,
  isBoundedList,
  isBoundedString,
  isOptionalBoundedString,
  isOptionalCalculation,
  isOptionalCitationIds,
  isRecord,
} from "./artifactGuards";
import {
  METRIC_TONES,
  MIN_TABLE_COLUMNS,
  MIN_TIMELINE_ITEMS,
  TIMELINE_DATE,
  type MetricsArtifact,
  type TableArtifact,
  type TimelineArtifact,
} from "./blockTypes";

/** Validates a stored metrics, timeline or table artifact, which is untrusted input. */
export function isBlockArtifact(
  value: Record<string, unknown>,
): value is Record<string, unknown> & (MetricsArtifact | TimelineArtifact | TableArtifact) {
  const headed =
    isBoundedString(value.id, ARTIFACT_LIMITS.labelLength) &&
    isBoundedString(value.title, ARTIFACT_LIMITS.titleLength) &&
    isOptionalBoundedString(value.subtitle, ARTIFACT_LIMITS.subtitleLength) &&
    isOptionalCitationIds(value.citationIds) &&
    isOptionalCalculation(value.calculation);
  if (!headed) return false;
  if (value.type === "metrics") {
    return isBoundedList(value.items, 1, ARTIFACT_LIMITS.metricItems, isMetricItem);
  }
  if (value.type === "timeline") {
    return isBoundedList(
      value.items,
      MIN_TIMELINE_ITEMS,
      ARTIFACT_LIMITS.timelineItems,
      isTimelineItem,
    );
  }
  return value.type === "table" && isTableBody(value);
}

function isMetricItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    isBoundedString(value.label, ARTIFACT_LIMITS.labelLength) &&
    Number.isFinite(value.value) &&
    (value.decimals === undefined || isIndex(value.decimals, ARTIFACT_LIMITS.decimals + 1)) &&
    isOptionalBoundedString(value.unit, ARTIFACT_LIMITS.labelLength) &&
    isOptionalBoundedString(value.note, ARTIFACT_LIMITS.captionLength) &&
    (value.current === undefined || typeof value.current === "boolean") &&
    (value.delta === undefined || isMetricDelta(value.delta))
  );
}

function isMetricDelta(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isFinite(value.value) &&
    isOptionalBoundedString(value.unit, ARTIFACT_LIMITS.labelLength) &&
    isOptionalBoundedString(value.text, ARTIFACT_LIMITS.labelLength) &&
    (METRIC_TONES as readonly unknown[]).includes(value.tone)
  );
}

function isTimelineItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.at === "string" &&
    TIMELINE_DATE.test(value.at) &&
    isBoundedString(value.title, ARTIFACT_LIMITS.titleLength) &&
    isOptionalBoundedString(value.detail, ARTIFACT_LIMITS.captionLength)
  );
}

function isTableBody(value: Record<string, unknown>): boolean {
  const { columns, rows, barColumn } = value;
  if (!isBoundedList(columns, MIN_TABLE_COLUMNS, ARTIFACT_LIMITS.tableColumns, isTableColumn)) {
    return false;
  }
  const list = columns as TableArtifact["columns"];
  const isRow = (row: unknown) => isBoundedList(row, list.length, list.length, isTableCell);
  return (
    isBoundedList(rows, 1, ARTIFACT_LIMITS.tableRows, isRow) &&
    (barColumn === undefined ||
      (isIndex(barColumn, list.length) && list[barColumn as number]!.numeric === true))
  );
}

function isTableColumn(value: unknown): boolean {
  return (
    isRecord(value) &&
    isBoundedString(value.label, ARTIFACT_LIMITS.labelLength) &&
    (value.numeric === undefined || typeof value.numeric === "boolean")
  );
}

function isTableCell(value: unknown): boolean {
  if (typeof value === "string") return value.length <= ARTIFACT_LIMITS.titleLength;
  return Number.isFinite(value);
}

function isIndex(value: unknown, length: number): boolean {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < length;
}
