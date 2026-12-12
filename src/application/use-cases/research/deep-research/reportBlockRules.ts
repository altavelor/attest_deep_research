import { ARTIFACT_LIMITS, CHART_TYPES, DERIVE_OPERATIONS, METRIC_TONES } from "@core/media";
import {
  MAX_REPORT_BLOCKS,
  REPORT_BLOCK_FENCE,
  REPORT_CHART_FENCE,
} from "@core/research/deepResearch";

export const REPORT_BLOCK_RULES = [
  "Present a set of figures as a block or as a table, never both. A table written in the text cites a source in every row; omit any column you cannot fill.",
  `Without being asked, add blocks where figures carry the answer, at most ${MAX_REPORT_BLOCKS} in the report and none for incomparable values, so never put annual and monthly figures on one axis.`,
  `Choose the form by the figures: one to three figures or one headline figure make a ${REPORT_BLOCK_FENCE} fenced block of type metrics; dates, stages or targets by year one of type timeline; objects described by several attributes with one comparable column one of type table; four or more comparable values a bar chart and five or more points over time a line chart, each in a ${REPORT_CHART_FENCE} fenced block.`,
  "A block title states the conclusion and its subtitle carries the unit and the date.",
  `A ${REPORT_CHART_FENCE} block is a JSON object with title, chartType (${CHART_TYPES.join(", ")}), series and optionally subtitle, highlight, variant, xLabel, yLabel, caption and citationIds. Each series has a name and points with an x label or number and a numeric y; use at most ${ARTIFACT_LIMITS.chartSeries} series with up to ${ARTIFACT_LIMITS.chartPointsPerSeries} points each. highlight is the category the question is about. variant "dumbbell" shows before and after as a bar chart of two series over the same categories.`,
  `A ${REPORT_BLOCK_FENCE} block is a JSON object with type (metrics, timeline or table), title and optionally subtitle and citationIds. metrics has up to ${ARTIFACT_LIMITS.metricItems} items, each with label, value and optionally unit, decimals, note, delta (value, unit, text and a tone of ${METRIC_TONES.join(", ")}) and current, true for the item the question is about. timeline has 2 to ${ARTIFACT_LIMITS.timelineItems} items, each with at (YYYY, YYYY-MM or YYYY-MM-DD), title and optionally detail. table has 2 to ${ARTIFACT_LIMITS.tableColumns} columns, each with label and numeric, up to ${ARTIFACT_LIMITS.tableRows} rows of strings and numbers and optionally barColumn, the index of a numeric column.`,
  "Copy every figure of a block exactly from the findings or source quotes, as a JSON number in a value, cell or point. Do not calculate, round or convert units yourself.",
  `To show a derived figure, write {"op": ..., "inputs": [...]} in place of a metrics value, a delta value or a table cell, with the inputs copied from the findings; it is computed and its calculation shown for you. op is one of ${DERIVE_OPERATIONS.join(", ")}: difference is the second input minus the first, percent-change the change from the first to the second in percent, ratio the first divided by the second, scale the first multiplied by a factor of 100, 1000, 1000000, 0.01 or 0.001; sum, average and product take two to eight inputs, the others two.`,
  "citationIds lists the source tokens of the findings the block rests on, without brackets; put no citation tokens in any other field of a block.",
].join(" ");
