import { ARTIFACT_LIMITS, isBoundedString, isRecord } from "./artifactGuards";
import {
  METRIC_TONES,
  MIN_TABLE_COLUMNS,
  MIN_TIMELINE_ITEMS,
  TIMELINE_DATE,
  type BlockInput,
  type DerivedFigure,
  type MetricDeltaInput,
  type MetricItemInput,
  type MetricTone,
  type TableColumn,
  type TableInput,
  type TimelineItem,
} from "./blockTypes";
import { isDerivedFigure } from "./derivation";

export type BlockValidation =
  { ok: true; value: BlockInput } | { ok: false; code: string; message: string };

class BlockInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Validates untrusted block arguments into a metrics, timeline or table input. Unknown fields,
 * `id` and `calculation` included, are not copied.
 */
export function validateBlockInput(input: unknown): BlockValidation {
  try {
    return { ok: true, value: readBlock(input) };
  } catch (error) {
    if (!(error instanceof BlockInputError)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}

function readBlock(input: unknown): BlockInput {
  if (!isRecord(input)) reject("invalid-block", "A block must be an object.");
  const { type } = input;
  if (type !== "metrics" && type !== "timeline" && type !== "table") {
    reject("invalid-block-type", "type must be metrics, timeline or table.");
  }
  const heading = {
    title: requiredText(input.title, ARTIFACT_LIMITS.titleLength, "title"),
    ...optional("subtitle", input.subtitle, ARTIFACT_LIMITS.subtitleLength),
    ...readCitationIds(input.citationIds),
  };
  if (type === "metrics") {
    const items = readList(input.items, 1, ARTIFACT_LIMITS.metricItems, "items").map(readMetric);
    return { type, ...heading, items };
  }
  if (type === "timeline") {
    const items = readList(
      input.items,
      MIN_TIMELINE_ITEMS,
      ARTIFACT_LIMITS.timelineItems,
      "items",
    ).map(readEvent);
    return { type, ...heading, items };
  }
  return { type, ...heading, ...readTable(input) };
}

function readMetric(raw: unknown): MetricItemInput {
  if (!isRecord(raw)) reject("invalid-item", "Each item must be an object.");
  const decimals = raw.decimals ?? undefined;
  if (
    decimals !== undefined &&
    !(
      Number.isInteger(decimals) &&
      Number(decimals) >= 0 &&
      Number(decimals) <= ARTIFACT_LIMITS.decimals
    )
  ) {
    reject("invalid-number", `decimals must be an integer from 0 to ${ARTIFACT_LIMITS.decimals}.`);
  }
  return {
    label: requiredText(raw.label, ARTIFACT_LIMITS.labelLength, "label"),
    value: readFigure(raw.value, "value"),
    ...(decimals !== undefined ? { decimals: decimals as number } : {}),
    ...optional("unit", raw.unit, ARTIFACT_LIMITS.labelLength),
    ...(raw.delta !== undefined && raw.delta !== null ? { delta: readDelta(raw.delta) } : {}),
    ...optional("note", raw.note, ARTIFACT_LIMITS.captionLength),
    ...(raw.current === true ? { current: true } : {}),
  };
}

function readDelta(raw: unknown): MetricDeltaInput {
  if (!isRecord(raw) || !(METRIC_TONES as readonly unknown[]).includes(raw.tone)) {
    reject("invalid-item", "delta needs a value and a tone of good, bad or neutral.");
  }
  return {
    value: readFigure(raw.value, "delta.value"),
    ...optional("unit", raw.unit, ARTIFACT_LIMITS.labelLength),
    ...optional("text", raw.text, ARTIFACT_LIMITS.labelLength),
    tone: raw.tone as MetricTone,
  };
}

function readEvent(raw: unknown): TimelineItem {
  if (!isRecord(raw) || typeof raw.at !== "string" || !TIMELINE_DATE.test(raw.at)) {
    reject("invalid-item", "Each item needs at as YYYY, YYYY-MM or YYYY-MM-DD.");
  }
  return {
    at: raw.at,
    title: requiredText(raw.title, ARTIFACT_LIMITS.titleLength, "title"),
    ...optional("detail", raw.detail, ARTIFACT_LIMITS.captionLength),
  };
}

function readTable(
  input: Record<string, unknown>,
): Pick<TableInput, "columns" | "rows" | "barColumn"> {
  const columns = readList(
    input.columns,
    MIN_TABLE_COLUMNS,
    ARTIFACT_LIMITS.tableColumns,
    "columns",
  ).map(readColumn);
  const rows = readList(input.rows, 1, ARTIFACT_LIMITS.tableRows, "rows").map((row) =>
    readList(row, columns.length, columns.length, "each row").map(readCell),
  );
  const { barColumn } = input;
  if (barColumn === undefined || barColumn === null) return { columns, rows };
  if (!Number.isInteger(barColumn) || columns[barColumn as number]?.numeric !== true) {
    reject("invalid-bar-column", "barColumn must be the index of a numeric column.");
  }
  return { columns, rows, barColumn: barColumn as number };
}

function readColumn(raw: unknown): TableColumn {
  if (!isRecord(raw)) reject("invalid-item", "Each column must be an object.");
  return {
    label: requiredText(raw.label, ARTIFACT_LIMITS.labelLength, "label"),
    ...(raw.numeric === true ? { numeric: true } : {}),
  };
}

function readCell(raw: unknown): string | number | DerivedFigure {
  if (typeof raw !== "string") return readFigure(raw, "cell");
  return readText(raw, ARTIFACT_LIMITS.titleLength, "cell");
}

function readFigure(raw: unknown, field: string): number | DerivedFigure {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (!isDerivedFigure(raw)) {
    reject("invalid-number", `${field} must be a finite number or a derivation with its inputs.`);
  }
  return { op: raw.op, inputs: [...raw.inputs] };
}

function readList(value: unknown, minimum: number, maximum: number, field: string): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    const range = minimum === maximum ? `${minimum}` : `${minimum} to ${maximum}`;
    reject("invalid-list", `${field} must be an array of ${range} entries.`);
  }
  return Array.from(value);
}

function readCitationIds(value: unknown): { citationIds?: string[] } {
  if (value === undefined || value === null) return {};
  const ids = readList(value, 0, ARTIFACT_LIMITS.citationIds, "citationIds");
  if (!ids.every((id) => isBoundedString(id, ARTIFACT_LIMITS.urlLength))) {
    reject("invalid-text", "citationIds must hold non-empty ids.");
  }
  return ids.length > 0 ? { citationIds: ids as string[] } : {};
}

function readText(value: unknown, maximum: number, field: string): string {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : undefined;
  if (text === undefined || text.length > maximum) {
    reject("invalid-text", `${field} must be a string of at most ${maximum} characters.`);
  }
  return text;
}

function requiredText(value: unknown, maximum: number, field: string): string {
  const text = readText(value, maximum, field);
  if (!text) reject("invalid-text", `${field} must not be empty.`);
  return text;
}

function optional<K extends string>(key: K, value: unknown, maximum: number) {
  const text = value === undefined || value === null ? "" : readText(value, maximum, key);
  return (text ? { [key]: text } : {}) as Partial<Record<K, string>>;
}

function reject(code: string, message: string): never {
  throw new BlockInputError(code, message);
}
