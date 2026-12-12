import {
  MIN_TIMELINE_ITEMS,
  type BlockInput,
  type DerivedFigure,
  type MetricItem,
  type MetricItemInput,
  type MetricsArtifact,
  type TableArtifact,
  type TimelineArtifact,
} from "./blockTypes";
import { deriveValue } from "./derivation";

export const MAX_DERIVED_FIGURES = 6;
const MIN_DELTA_DECIMALS = 2;

type ResolvedBlock =
  Omit<MetricsArtifact, "id"> | Omit<TimelineArtifact, "id"> | Omit<TableArtifact, "id">;

/**
 * Computes the derived figures of a validated block and writes their working into `calculation`.
 * An item or row is removed when a derivation in it fails or would exceed six derived figures.
 * Returns null when fewer entries remain than the block needs.
 */
export function resolveBlock(input: BlockInput): ResolvedBlock | null {
  if (input.type === "timeline") {
    return input.items.length >= MIN_TIMELINE_ITEMS ? { ...input } : null;
  }
  const lines: string[] = [];
  const block =
    input.type === "metrics"
      ? { ...input, items: keepDerivable(input.items, resolveMetric, lines) }
      : { ...input, rows: keepDerivable(input.rows, resolveRow, lines) };
  const entries = block.type === "metrics" ? block.items : block.rows;
  if (entries.length === 0) return null;
  return lines.length > 0 ? { ...block, calculation: { lines } } : block;
}

function keepDerivable<S, T>(
  entries: readonly S[],
  resolve: (entry: S, working: string[]) => T | null,
  lines: string[],
): T[] {
  return entries.flatMap((entry) => {
    const working: string[] = [];
    const resolved = resolve(entry, working);
    if (resolved === null || lines.length + working.length > MAX_DERIVED_FIGURES) return [];
    lines.push(...working);
    return [resolved];
  });
}

function resolveMetric(item: MetricItemInput, working: string[]): MetricItem | null {
  const { value, delta, ...rest } = item;
  const resolved = figure(value, working, item.decimals);
  if (resolved === null) return null;
  if (!delta) return { ...rest, value: resolved };
  const change = figure(delta.value, working, Math.max(item.decimals ?? 0, MIN_DELTA_DECIMALS));
  return change === null ? null : { ...rest, value: resolved, delta: { ...delta, value: change } };
}

function resolveRow(
  row: readonly (string | number | DerivedFigure)[],
  working: string[],
): (string | number)[] | null {
  const cells: (string | number)[] = [];
  for (const cell of row) {
    const resolved = typeof cell === "string" ? cell : figure(cell, working);
    if (resolved === null) return null;
    cells.push(resolved);
  }
  return cells;
}

function figure(
  value: number | DerivedFigure,
  working: string[],
  decimals?: number,
): number | null {
  if (typeof value === "number") return value;
  const derived = deriveValue(value, decimals);
  if (!derived) return null;
  working.push(derived.line);
  return derived.value;
}
