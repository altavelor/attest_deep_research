import {
  WebRequestTotals,
  WebSourceDiagnostic,
  WebSourceOutcome,
  WebSourceSelectionDiagnostics,
} from "@core/diagnostics";
import { MAX_TRACED_WEB_SEARCHES, MAX_TRACED_WEB_SOURCES } from "@core/diagnosticsWeb";
import { formatDuration } from "../report/format";
import { countOf, recordOf, recordsOf } from "../report/rowReaders";
import { BadgeVariant, badge, dataTable, dl, mono, panel } from "./primitives";
import { ReportChild, ReportNode, el } from "./tree";

const SOURCE_OUTCOME_VARIANT: Record<WebSourceOutcome, BadgeVariant> = {
  queried: "success",
  excluded: "neutral",
  "intent-filtered": "neutral",
  "health-skipped": "warning",
  "deadline-exceeded": "warning",
  cancelled: "neutral",
  cached: "neutral",
  failed: "danger",
  "not-needed": "neutral",
};

function optional(value: string | number | undefined): string | number {
  return value === undefined ? "—" : value;
}

function sourceRow(source: WebSourceDiagnostic): ReportChild[] {
  return [
    optional(source.queryOrder),
    optional(countOf(source.wave)),
    source.label,
    mono(source.sourceId),
    badge(source.activation, "neutral"),
    badge(source.outcome, SOURCE_OUTCOME_VARIANT[source.outcome] ?? "neutral"),
    optional(countOf(source.requests)),
    optional(source.returnedResults),
    optional(source.promptResults),
    source.durationMs === undefined ? "—" : formatDuration(source.durationMs),
    source.reason ?? "—",
  ];
}

/** Lists the cascade stage and the number of waves run, skipping values a saved report does not hold. */
function stageRows(selection: WebSourceSelectionDiagnostics): Array<[string, ReportNode | string]> {
  const rows: Array<[string, ReportNode | string]> = [];
  if (selection.stage === "direct" || selection.stage === "refine") {
    rows.push(["Stage", badge(selection.stage, "neutral")]);
  }
  const waves = countOf(selection.waves);
  if (waves !== undefined) rows.push(["Waves run", String(waves)]);
  return rows;
}

/**
 * Draws the per-source web selection block: run-wide limits and deadline,
 * the resolved intent for Thinking runs, and the outcome of every source.
 * Returns null when the run carries no selection diagnostics.
 */
export function webSourceSelectionNode(
  selection: WebSourceSelectionDiagnostics | null | undefined,
  title = "Web source selection",
): ReportNode | null {
  if (!selection || typeof selection !== "object") return null;
  const ordered = (
    recordsOf(selection.sources).slice(
      0,
      MAX_TRACED_WEB_SOURCES,
    ) as unknown as WebSourceDiagnostic[]
  ).sort(
    (a, b) => (a.queryOrder ?? Number.MAX_SAFE_INTEGER) - (b.queryOrder ?? Number.MAX_SAFE_INTEGER),
  );
  const rows: Array<[string, ReportNode | string]> = [
    ["Mode", badge(selection.mode, "accent")],
    ...stageRows(selection),
    [
      "Deadline",
      el(
        "span",
        undefined,
        formatDuration(selection.deadlineMs),
        selection.deadlineExceeded && badge("exceeded", "warning"),
        selection.cancelled && badge("cancelled", "neutral"),
      ),
    ],
    ["Per-source limit", String(selection.perSourceLimit)],
  ];
  if (selection.mergedLimit !== undefined)
    rows.push(["Merged limit", String(selection.mergedLimit)]);
  if (selection.language) rows.push(["Language", selection.language]);
  if (selection.intent !== undefined) {
    rows.push([
      "Intent",
      el(
        "span",
        undefined,
        selection.intent,
        selection.intentOrigin && badge(selection.intentOrigin, "neutral"),
      ),
    ]);
  }
  if (selection.intentReason) rows.push(["Intent reason", selection.intentReason]);
  const requests = countOf(selection.requests);
  if (requests !== undefined) {
    rows.push([
      "Provider requests",
      `${requests} (from cache ${countOf(selection.cached) ?? 0}, new results ${countOf(selection.newResults) ?? 0})`,
    ]);
  }

  return panel(
    title,
    [
      dl(rows),
      ordered.length > 0 &&
        dataTable(
          [
            "#",
            "Wave",
            "Source",
            "ID",
            "Activation",
            "Outcome",
            "Requests",
            "Returned",
            "In prompt",
            "Duration",
            "Reason",
          ],
          ordered.map(sourceRow),
        ),
    ],
    selection.query,
  );
}

/**
 * Draws one block per Thinking-mode `search_web` call. Each call runs its own
 * source selection, so they are listed in call order rather than merged.
 */
export function webSourceSelectionsNode(
  selections: readonly WebSourceSelectionDiagnostics[] | null | undefined,
  omitted = 0,
): ReportNode | null {
  if (!Array.isArray(selections) || selections.length === 0) return null;
  const traced = selections as readonly WebSourceSelectionDiagnostics[];
  const shown = traced.slice(0, MAX_TRACED_WEB_SEARCHES);
  const omittedTotal = omitted + traced.length - shown.length;
  const total = shown.length + omittedTotal;
  return el(
    "div",
    "dr-panels",
    ...shown.map((selection, index) =>
      webSourceSelectionNode(selection, `Web search ${index + 1} of ${total}`),
    ),
    omittedTotal > 0 && el("p", "dr-note", `${shown.length} of ${total} searches traced`),
  );
}

/**
 * Draws the provider request counts of a run: one row per source and a total
 * row. Returns null when the run saved no request totals.
 */
export function webRequestsNode(totals: WebRequestTotals | null | undefined): ReportNode | null {
  const saved = recordOf(totals);
  if (!saved) return null;
  const bySource = recordOf(saved.bySource) ?? {};
  const sourceRows: ReportChild[][] = Object.entries(bySource).flatMap(([sourceId, entry]) => {
    const count = recordOf(entry);
    return count
      ? [
          [
            mono(sourceId),
            countOf(count.requests) ?? 0,
            countOf(count.failed) ?? 0,
            countOf(count.cached) ?? 0,
          ],
        ]
      : [];
  });
  const rows = sourceRows.slice(0, MAX_TRACED_WEB_SOURCES);
  rows.push([
    "Total",
    countOf(saved.requests) ?? 0,
    countOf(saved.failed) ?? 0,
    countOf(saved.cached) ?? 0,
  ]);
  return panel("Provider requests", [
    dl([
      ["Searches", String(countOf(saved.searches) ?? 0)],
      ["Unique URLs", String(countOf(saved.uniqueUrls) ?? 0)],
    ]),
    dataTable(["Source", "Requests", "Failed", "From cache"], rows),
    sourceRows.length > MAX_TRACED_WEB_SOURCES &&
      el("p", "dr-note", `${MAX_TRACED_WEB_SOURCES} of ${sourceRows.length} sources shown`),
  ]);
}
