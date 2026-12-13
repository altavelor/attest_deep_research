import { PRESENT_CHART_TOOL, ToolParseResult, toolFailure } from "@core/agent";
import {
  ARTIFACT_LIMITS,
  CHART_TYPES,
  ChartArtifact,
  MetricsArtifact,
  shapeChart,
  validateChartInput,
} from "@core/media";
import { bool, defineTool, enumOf, raw, str, text } from "@application/sources/tools";
import { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";
import { PRESENTATION_NOTE } from "./MediaTools";

interface PresentChartInput {
  chart: Omit<ChartArtifact, "id">;
  requested: boolean;
}

export type PresentChartOutput =
  | { artifactId: string; chartType: string; seriesCount: number; note: string }
  | { artifactId: string; type: MetricsArtifact["type"]; note: string };

export const PresentChartTool = defineTool<
  { artifacts: AnswerArtifactRegistry },
  PresentChartInput,
  PresentChartOutput
>({
  name: PRESENT_CHART_TOOL,
  description:
    "Render a bar, line, scatter, or pie chart below the answer from data you already have. `series` is required: [{name, points:[{x,y}]}]. Supply data only — markup, SVG, styles, and URLs are rejected. Values too few or too sparse to plot are drawn as metric cards or returned as a table to write, unless `requested` is true.",
  schema: {
    title: str(ARTIFACT_LIMITS.titleLength, { required: true, description: "Chart title." }),
    subtitle: str(ARTIFACT_LIMITS.subtitleLength, {
      description: "What is measured, its units and period.",
    }),
    chartType: enumOf(CHART_TYPES, { required: true, description: "Chart form." }),
    variant: enumOf(["dumbbell"], {
      description:
        "Before-and-after comparison: a bar chart of two series over the same categories.",
    }),
    highlight: str(ARTIFACT_LIMITS.labelLength, {
      description: "Category label to emphasise in a one-series bar chart.",
    }),
    xLabel: str(ARTIFACT_LIMITS.labelLength, { description: "Category axis label." }),
    yLabel: str(ARTIFACT_LIMITS.labelLength, { description: "Value axis label." }),
    caption: text({ maxLength: ARTIFACT_LIMITS.captionLength, description: "Short caption." }),
    series: raw(
      {
        type: "array",
        description: `Data to plot. One entry per series; ${ARTIFACT_LIMITS.chartSeries} series max.`,
        minItems: 1,
        maxItems: ARTIFACT_LIMITS.chartSeries,
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              maxLength: ARTIFACT_LIMITS.labelLength,
              description: "Series name shown in the legend.",
            },
            points: {
              type: "array",
              description: `Points of this series; ${ARTIFACT_LIMITS.chartPointsPerSeries} max.`,
              minItems: 1,
              maxItems: ARTIFACT_LIMITS.chartPointsPerSeries,
              items: {
                type: "object",
                properties: {
                  x: {
                    type: ["string", "number"],
                    description: "Category label or numeric position.",
                  },
                  y: { type: "number", description: "Finite numeric value." },
                },
                required: ["x", "y"],
                additionalProperties: false,
              },
            },
          },
          required: ["name", "points"],
          additionalProperties: false,
        },
      },
      { required: true },
    ),
    requested: bool({
      description:
        "True only when the user asked for this chart; it is then drawn exactly as supplied.",
    }),
  },
  parse: (input): ToolParseResult<PresentChartInput> => {
    const allowed = new Set([
      "title",
      "subtitle",
      "chartType",
      "variant",
      "highlight",
      "xLabel",
      "yLabel",
      "caption",
      "series",
      "requested",
    ]);
    const unknown = Object.keys(input).find((key) => !allowed.has(key));
    if (unknown) {
      return toolFailure("unknown-property", `present_chart does not accept "${unknown}".`);
    }
    const validation = validateChartInput(input);
    if (!validation.ok) return toolFailure(validation.code, validation.message);
    return { ok: true, value: { chart: validation.value, requested: input.requested === true } };
  },
  execute: async (deps, { chart, requested }) => {
    const artifactId = deps.artifacts.nextArtifactId("chart");
    const supplied: ChartArtifact = { ...chart, id: artifactId };
    const drawn = requested ? supplied : shapeChart(supplied);
    if ("table" in drawn) {
      return toolFailure(
        "chart-as-table",
        `Not drawn: a plot of these values would mislead. Write this table in the answer:\n\n${drawn.table}`,
      );
    }
    if (!deps.artifacts.add(drawn)) {
      return toolFailure("chart-rejected", "The chart could not be added to this answer.");
    }
    if (drawn.type === "metrics") {
      return { ok: true, value: { artifactId, type: drawn.type, note: PRESENTATION_NOTE } };
    }
    return {
      ok: true,
      value: {
        artifactId,
        chartType: chart.chartType,
        seriesCount: chart.series.length,
        note: PRESENTATION_NOTE,
      },
    };
  },
});
