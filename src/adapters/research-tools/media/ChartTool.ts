import { PRESENT_CHART_TOOL, ToolParseResult, toolFailure } from "@core/agent";
import { ARTIFACT_LIMITS, CHART_TYPES, validateChartInput } from "@core/media";
import { defineTool, enumOf, raw, str, text } from "@application/sources/tools";
import { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";
import { PRESENTATION_NOTE } from "./MediaTools";

export interface PresentChartOutput {
  artifactId: string;
  chartType: string;
  seriesCount: number;
  note: string;
}

export const PresentChartTool = defineTool<
  { artifacts: AnswerArtifactRegistry },
  Record<string, unknown>,
  PresentChartOutput
>({
  name: PRESENT_CHART_TOOL,
  description:
    "Render a bar, line, scatter, or pie chart below the answer from data you already have. `series` is required: [{name, points:[{x,y}]}]. Supply data only — markup, SVG, styles, and URLs are rejected.",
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
  },
  parse: (input): ToolParseResult<Record<string, unknown>> => {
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
    ]);
    const unknown = Object.keys(input).find((key) => !allowed.has(key));
    if (unknown) {
      return toolFailure("unknown-property", `present_chart does not accept "${unknown}".`);
    }
    const validation = validateChartInput(input);
    if (!validation.ok) return toolFailure(validation.code, validation.message);
    return { ok: true, value: validation.value as unknown as Record<string, unknown> };
  },
  execute: async (deps, input) => {
    const artifactId = deps.artifacts.nextArtifactId("chart");
    const chart = { ...(input as object), id: artifactId } as Parameters<
      AnswerArtifactRegistry["add"]
    >[0];
    if (!deps.artifacts.add(chart)) {
      return toolFailure("chart-rejected", "The chart could not be added to this answer.");
    }
    const series = Array.isArray(input.series) ? input.series.length : 0;
    return {
      ok: true,
      value: {
        artifactId,
        chartType: String(input.chartType),
        seriesCount: series,
        note: PRESENTATION_NOTE,
      },
    };
  },
});
