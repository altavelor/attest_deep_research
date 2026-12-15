import {
  ARTIFACT_LIMITS,
  artifactMarkdown,
  chartFallbackTable,
  isAnswerArtifact,
  isDumbbellShaped,
  resolveBlock,
  shapeChart,
  validateBlockInput,
  validateChartInput,
  type AnswerArtifact,
  type BlockInput,
  type ChartPoint,
  type ChartType,
  type MetricItemInput,
} from "@core/media";
import { hasExactJsonNumbers, withoutCitationTokens, type Grounding } from "./reportGrounding";

type BlockContent = AnswerArtifact | { table: string };

export interface ReportBlockChecks {
  grounding: Grounding;
  resolveCitations: (ids: readonly string[]) => string[];
  fallback?(body: string): string | undefined;
}

/**
 * Reads the body of one chart or block fence as untrusted JSON. It returns the artifact holding
 * only grounded figures and known citations, a Markdown table when what remains cannot stand as
 * one, or undefined when nothing does.
 */
export function readReportBlock(
  kind: "chart" | "block",
  body: string,
  id: string,
  { grounding, resolveCitations }: ReportBlockChecks,
): BlockContent | undefined {
  const parsed = parseBody(body);
  if (!parsed) return undefined;
  const { content, cited } = parsed;
  const citationIds = resolveCitations(cited).slice(0, ARTIFACT_LIMITS.citationIds);
  content.citationIds = citationIds;
  const read =
    kind === "chart" ? readChart(content, id, grounding) : readBlock(content, id, grounding);
  if (!read) return undefined;
  if ("table" in read) {
    const sources = citationIds.map((citation) => `[${citation}]`).join(" ");
    return { table: [read.table, sources].filter(Boolean).join("\n\n") };
  }
  return isAnswerArtifact(read) ? read : undefined;
}

/**
 * Parses a fence body, taking citation tokens out of its strings and listing them together with
 * the ids it names.
 */
function parseBody(
  body: string,
): { content: Record<string, unknown>; cited: string[] } | undefined {
  const cited: string[] = [];
  let content: unknown;
  try {
    content = JSON.parse(body, (_key, value: unknown) =>
      typeof value === "string" ? withoutCitationTokens(value, "", cited) : value,
    );
  } catch {
    return undefined;
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  if (!hasExactJsonNumbers(body)) return undefined;
  const { citationIds } = content as Record<string, unknown>;
  const named = Array.isArray(citationIds)
    ? citationIds.filter((id): id is string => typeof id === "string" && id !== "")
    : [];
  return { content: content as Record<string, unknown>, cited: [...named, ...cited] };
}

/** Drops ungrounded points; a pie that lost a slice is listed, as its shares would be false. */
function readChart(
  content: Record<string, unknown>,
  id: string,
  grounding: Grounding,
): BlockContent | undefined {
  const validated = validateChartInput(content);
  if (!validated.ok) return undefined;
  const { variant, series: written, ...rest } = validated.value;
  const series = written.flatMap((entry) => {
    const points = entry.points.filter((point) =>
      isGroundedPoint(point, rest.chartType, grounding),
    );
    return points.length > 0 ? [{ ...entry, points }] : [];
  });
  if (series.length === 0) return undefined;
  const chart = {
    ...rest,
    ...(variant && isDumbbellShaped(rest.chartType, series) ? { variant } : {}),
    series,
    id,
  };
  const total = (entries: typeof series) => entries.flatMap((entry) => entry.points).length;
  if (chart.chartType === "pie" && total(series) < total(written)) {
    return { table: chartFallbackTable(chart) };
  }
  return shapeChart(chart);
}

/** A scatter plots its category as a coordinate, so it needs grounding too. */
function isGroundedPoint({ x, y }: ChartPoint, type: ChartType, grounding: Grounding): boolean {
  if (!grounding.number(y)) return false;
  if (type !== "scatter") return true;
  return typeof x === "number" ? grounding.number(x) : grounding.text(x);
}

function readBlock(
  content: Record<string, unknown>,
  id: string,
  grounding: Grounding,
): BlockContent | undefined {
  const validated = validateBlockInput(content);
  if (!validated.ok) return undefined;
  const block = groundedBlock(validated.value, grounding);
  const resolved = resolveBlock(block);
  if (resolved) return { ...resolved, id };
  if (block.type !== "timeline" || block.items.length === 0) return undefined;
  return {
    table: artifactMarkdown({
      type: "table",
      id,
      title: block.title,
      ...(block.subtitle ? { subtitle: block.subtitle } : {}),
      columns: [{ label: "" }, { label: "" }],
      rows: block.items.map(({ at, title, detail }) => [
        at,
        [title, detail].filter(Boolean).join(" — "),
      ]),
    }),
  };
}

/**
 * Removes the items and rows that hold a figure the material does not, and every row of a table
 * whose column labels hold one.
 */
function groundedBlock(block: BlockInput, grounding: Grounding): BlockInput {
  switch (block.type) {
    case "metrics":
      return {
        ...block,
        items: block.items
          .filter(
            ({ value, delta }) =>
              grounding.figure(value) && (!delta || grounding.figure(delta.value)),
          )
          .map((item) => withGroundedText(item, grounding)),
      };
    case "timeline":
      return {
        ...block,
        items: block.items
          .filter(
            ({ at, title, detail = "" }) =>
              grounding.number(Number(at.slice(0, 4))) &&
              grounding.text(title) &&
              grounding.text(detail),
          )
          .map((item) => ({ ...item, at: grounding.date(item.at) })),
      };
    case "table": {
      const headed = block.columns.every(({ label }) => grounding.label(label));
      return {
        ...block,
        rows: block.rows.filter(
          (row) =>
            headed &&
            row.every((cell) =>
              typeof cell === "string" ? grounding.text(cell) : grounding.figure(cell),
            ),
        ),
      };
    }
  }
}

/** Drops a note or a delta text that states a number the material does not hold. */
function withGroundedText(
  { note, delta, ...item }: MetricItemInput,
  grounding: Grounding,
): MetricItemInput {
  const grounded: MetricItemInput = {
    ...item,
    ...(note && grounding.text(note) ? { note } : {}),
  };
  if (delta) {
    const { text, ...change } = delta;
    grounded.delta = { ...change, ...(text && grounding.text(text) ? { text } : {}) };
  }
  return grounded;
}
