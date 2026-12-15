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
    key !== "citationIds" && key !== "columns" && Array.isArray(value) ? (value as unknown[]) : [],
  );
  const rows = entryRows(entries)
    .filter((row) => row.some(Boolean))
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

/**
 * Reads the entries as rows of equally placed cells: a table row keeps its positions, a record its
 * value under each key any record has, and a chart series yields one row for each of its points.
 */
function entryRows(entries: readonly unknown[]): string[][] {
  const flat = entries.flatMap((entry) =>
    isRecord(entry) && Array.isArray(entry.points)
      ? entry.points.map((point) => ({ name: entry.name, ...(isRecord(point) ? point : {}) }))
      : [entry],
  );
  const keys = [
    ...new Set(
      flat.flatMap((entry) =>
        isRecord(entry) ? Object.keys(entry).filter((key) => cellText(entry[key])) : [],
      ),
    ),
  ];
  return flat.map((entry) => {
    const values = Array.isArray(entry)
      ? entry
      : isRecord(entry)
        ? keys.map((key) => entry[key])
        : [entry];
    return values.map((value) => cellText(value) ?? "");
  });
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
