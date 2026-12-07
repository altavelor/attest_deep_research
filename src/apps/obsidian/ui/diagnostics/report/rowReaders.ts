export type Rec = Record<string, unknown>;

export interface TimeSpan {
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
}

export function recordOf(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : undefined;
}

export function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function recordsOf(value: unknown): Rec[] {
  return listOf(value).flatMap((entry) => {
    const record = recordOf(entry);
    return record ? [record] : [];
  });
}

export function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export const MAX_READ_COUNT = 1_000_000_000;

/** Returns the value when it is a finite non-negative number, cut to one billion so sums of hostile counts stay printable. */
export function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(value, MAX_READ_COUNT)
    : undefined;
}

/** Returns the text when it parses as a point in time, else undefined. */
export function timeText(value: unknown): string | undefined {
  const text = textOf(value);
  return text !== undefined && Number.isFinite(Date.parse(text)) ? text : undefined;
}

/** Keeps the two times that parse and adds the duration only when both exist and the end does not precede the start. */
export function timeSpan(startedAt: unknown, endedAt: unknown): TimeSpan {
  const start = timeText(startedAt);
  const end = timeText(endedAt);
  const span: TimeSpan = {};
  if (start !== undefined) span.startedAt = start;
  if (end !== undefined) span.endedAt = end;
  if (start !== undefined && end !== undefined && Date.parse(end) >= Date.parse(start)) {
    span.durationMs = Date.parse(end) - Date.parse(start);
  }
  return span;
}

/** Returns the sum of the valid counts, or null when none is valid. */
export function sumCounts(values: readonly unknown[]): number | null {
  const counts = values.map(countOf).filter((count): count is number => count !== undefined);
  return counts.length === 0 ? null : counts.reduce((sum, count) => sum + count, 0);
}

/** Adds the valid counts of every tool map per tool name without ever assigning to the object prototype. */
export function mergeToolCounts(maps: readonly unknown[]): Record<string, number> {
  const merged = new Map<string, number>();
  for (const map of maps) {
    for (const [name, value] of Object.entries(recordOf(map) ?? {})) {
      const count = countOf(value);
      if (count !== undefined) merged.set(name, (merged.get(name) ?? 0) + count);
    }
  }
  return Object.fromEntries(merged);
}
