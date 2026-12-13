import { ARTIFACT_LIMITS, DERIVE_OPERATIONS, METRIC_TONES } from "@core/media";
import { REPORT_BLOCK_FENCE, REPORT_CHART_FENCE } from "./deepResearch/reportBlocks";

/** The rule that makes the model write figures as blocks, taken only from `figureSource`. */
export function answerBlockRule(figureSource: string): string {
  return (
    "Where figures carry the answer, however short it is, write them as a block in the answer " +
    "itself, where the reader needs it, without calling a tool. The figures decide the form: the " +
    `same objects at two moments or in two states are an ${REPORT_CHART_FENCE} bar chart with ` +
    "variant dumbbell; five or more points over time are a line chart; four or more values of one " +
    "measure are a bar chart, or a pie for shares of a whole, never metrics; dates or stages are an " +
    `${REPORT_BLOCK_FENCE} block of type timeline; objects with several attributes and one ` +
    "comparable column are one of type table; only one to three separate figures, or one headline " +
    "figure, are one of type metrics. Never write figures as a Markdown table. The opening sentence " +
    "still answers in words and may state the same figures; otherwise a block replaces any list or " +
    "table of its figures. Keep incomparable values off one axis and use only figures from " +
    `${figureSource}.`
  );
}

export const ANSWER_BLOCK_RULE = answerBlockRule("tools or the user");

export const BLOCK_FORMAT_RULE =
  `The body of a fence is one JSON object with exactly these keys. ${REPORT_BLOCK_FENCE}: ` +
  `{"type": "metrics", "title", "subtitle", "citationIds", "items": [{"label", "value", "unit", ` +
  `"note", "delta": {"value", "text", "tone": ${METRIC_TONES.join("|")}}, "current"}]}, ` +
  `{"type": "timeline", "title", "items": [{"at": YYYY, YYYY-MM or YYYY-MM-DD, "title", "detail"}]} ` +
  `or {"type": "table", "title", "columns": [{"label", "numeric"}], "rows": [[...]], "barColumn"}. ` +
  `${REPORT_CHART_FENCE}: {"title", "subtitle", "chartType": bar|line|pie|scatter, "variant": ` +
  `"dumbbell", "highlight", "citationIds", "series": [{"name", "points": [{"x", "y"}]}]}. A ` +
  "dumbbell has two series over the same x, the earlier first; highlight names the x the question " +
  `is about; leave out what does not apply. At most ${ARTIFACT_LIMITS.metricItems} metrics, ` +
  `${ARTIFACT_LIMITS.timelineItems} events, ${ARTIFACT_LIMITS.tableColumns} columns, ` +
  `${ARTIFACT_LIMITS.tableRows} rows, ${ARTIFACT_LIMITS.chartSeries} series and ` +
  `${ARTIFACT_LIMITS.chartPointsPerSeries} points. "value" and "y" are JSON numbers, never a ` +
  "string, a range or an approximation. The title states the conclusion, the subtitle the unit " +
  "and date; citationIds are evidence ids or labels without brackets, with no citation tokens elsewhere. A " +
  `derived value is {"op": ${DERIVE_OPERATIONS.join("|")}, "inputs": [numbers]}, difference and ` +
  "percent-change going from the first input to the second.";
