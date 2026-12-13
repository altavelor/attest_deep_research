import { ARTIFACT_LIMITS, artifactMarkdown } from "@core/media";
import { isRecord } from "@core/media/artifactGuards";

const CITATION_ID = /^[^[\]\s]+$/u;

/**
 * Writes the entries of a chart or block that cannot be drawn as a Markdown table with its sources,
 * so that the figures stay in the answer. Returns undefined when the body holds no readable entry.
 */
export function answerBlockFallback(body: string): string | undefined {
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isRecord(content)) return undefined;
  const entries = Object.entries(content).flatMap(([key, value]) =>
    key !== "citationIds" && key !== "columns" && Array.isArray(value) ? value : [],
  );
  const rows = entries
    .flatMap(entryRows)
    .filter((row) => row.length > 0)
    .slice(0, ARTIFACT_LIMITS.tableRows);
  if (rows.length === 0) return undefined;
  const width = Math.min(ARTIFACT_LIMITS.tableColumns, Math.max(...rows.map((row) => row.length)));
  const table = artifactMarkdown({
    type: "table",
    id: "",
    title: cellText(content.title) ?? "",
    columns: Array.from({ length: width }, (_, index) => ({
      label: cellText(columnsOf(content)[index]) ?? "",
    })),
    rows: rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? "")),
  });
  return [table, sourceTokens(content.citationIds)].filter(Boolean).join("\n\n");
}

/** Reads one entry as rows of cells; a chart series yields one row for each of its points. */
function entryRows(entry: unknown): string[][] {
  if (isRecord(entry) && Array.isArray(entry.points)) {
    const name = cellText(entry.name);
    return entry.points.map((point) => [...(name ? [name] : []), ...cells(point)]);
  }
  return [cells(entry)];
}

function cells(entry: unknown): string[] {
  const values = Array.isArray(entry) ? entry : isRecord(entry) ? Object.values(entry) : [entry];
  return values.map(cellText).filter((text) => text !== undefined);
}

function cellText(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (isRecord(value)) return cellText(value.label);
  if (typeof value !== "string" || !value.trim()) return undefined;
  return value.trim().slice(0, ARTIFACT_LIMITS.titleLength);
}

function columnsOf(content: Record<string, unknown>): unknown[] {
  return Array.isArray(content.columns) ? content.columns : [];
}

function sourceTokens(ids: unknown): string {
  if (!Array.isArray(ids)) return "";
  return ids
    .filter((id): id is string => typeof id === "string" && CITATION_ID.test(id))
    .slice(0, ARTIFACT_LIMITS.citationIds)
    .map((id) => `[${id}]`)
    .join(" ");
}
