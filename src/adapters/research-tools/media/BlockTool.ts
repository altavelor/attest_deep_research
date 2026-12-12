import { PRESENT_BLOCK_TOOL, ToolParseResult, toolFailure } from "@core/agent";
import {
  ARTIFACT_LIMITS,
  BlockInput,
  DERIVE_OPERATIONS,
  MAX_DERIVATION_INPUTS,
  MAX_DERIVED_FIGURES,
  METRIC_TONES,
  resolveBlock,
  validateBlockInput,
} from "@core/media";
import { defineTool, enumOf, raw, str, strArray } from "@application/sources/tools";
import { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";
import { PRESENTATION_NOTE } from "./MediaTools";

const BLOCK_TYPES: readonly BlockInput["type"][] = ["metrics", "timeline", "table"];
const DATE_LENGTH = "YYYY-MM-DD".length;
const SOURCE_TOKEN =
  /[ \t]*\[(?:(?:url|web|index):|source-\d+:revision-\d+|s\d+(?:r\d+)?(?=\]))[^[\]\n]*\]/gu;

function textSchema(maxLength: number, description?: string): Record<string, unknown> {
  return { type: "string", maxLength, ...(description ? { description } : {}) };
}

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return { type: "object", additionalProperties: false, properties, required };
}

function listSchema(maxItems: number, items: Record<string, unknown>): Record<string, unknown> {
  return { type: "array", maxItems, items };
}

const DERIVATION = objectSchema(
  {
    op: {
      ...textSchema(
        ARTIFACT_LIMITS.labelLength,
        "difference is the second input minus the first, percent-change the change from the first " +
          "to the second in percent, ratio the first divided by the second, scale the first " +
          "multiplied by 100, 1000, 1000000, 0.01 or 0.001; sum, average and product take two " +
          "or more inputs, the others two.",
      ),
      enum: [...DERIVE_OPERATIONS],
    },
    inputs: listSchema(MAX_DERIVATION_INPUTS, { type: "number" }),
  },
  ["op", "inputs"],
);

const FIGURE = { anyOf: [{ type: "number" }, DERIVATION] };

const METRIC = objectSchema(
  {
    label: textSchema(ARTIFACT_LIMITS.labelLength),
    value: FIGURE,
    unit: textSchema(ARTIFACT_LIMITS.labelLength),
    decimals: { type: "integer", minimum: 0, maximum: ARTIFACT_LIMITS.decimals },
    note: textSchema(ARTIFACT_LIMITS.captionLength),
    delta: objectSchema(
      {
        value: FIGURE,
        unit: textSchema(ARTIFACT_LIMITS.labelLength),
        text: textSchema(ARTIFACT_LIMITS.labelLength, "What the change is measured against."),
        tone: { ...textSchema(ARTIFACT_LIMITS.labelLength), enum: [...METRIC_TONES] },
      },
      ["value", "tone"],
    ),
    current: { type: "boolean", description: "True for the item the question is about." },
  },
  ["label", "value"],
);

const EVENT = objectSchema(
  {
    at: textSchema(DATE_LENGTH, "YYYY, YYYY-MM or YYYY-MM-DD."),
    title: textSchema(ARTIFACT_LIMITS.titleLength),
    detail: textSchema(ARTIFACT_LIMITS.captionLength),
  },
  ["at", "title"],
);

const COLUMN = objectSchema(
  { label: textSchema(ARTIFACT_LIMITS.labelLength), numeric: { type: "boolean" } },
  ["label"],
);

const CELL = { anyOf: [textSchema(ARTIFACT_LIMITS.titleLength), ...FIGURE.anyOf] };

/** Takes citation tokens out of the texts of a block; the ids it cites stay as written. */
function withoutTextCitations({ citationIds, ...block }: BlockInput): unknown {
  const texts: object = JSON.parse(JSON.stringify(block), (_key, value: unknown) =>
    typeof value === "string" ? value.replace(SOURCE_TOKEN, "").trim() : value,
  );
  return { ...texts, citationIds };
}

function entryCount(block: BlockInput): number {
  return block.type === "table" ? block.rows.length : block.items.length;
}

/** Tells the model which share of the entries is missing from the block, so it can write them. */
function blockNote(total: number, drawn: number): string {
  if (drawn === total) return PRESENTATION_NOTE;
  return (
    `${total - drawn} of ${total} entries were not drawn, as a figure could not be computed or ` +
    `the block passed ${MAX_DERIVED_FIGURES} derivations; write them in the answer. ` +
    PRESENTATION_NOTE
  );
}

export interface PresentBlockOutput {
  artifactId: string;
  type: BlockInput["type"];
  note: string;
}

export const PresentBlockTool = defineTool<
  { artifacts: AnswerArtifactRegistry },
  BlockInput,
  PresentBlockOutput
>({
  name: PRESENT_BLOCK_TOOL,
  description:
    'Render a block of figures below the answer. type "metrics" takes items with label and value, "timeline" items with at and title, "table" columns and rows. A value, delta value or cell may be {"op", "inputs"}: it is computed and its working shown. Use only figures from tools or the user, and put no citation tokens or markup in any text. ' +
    `One block computes at most ${MAX_DERIVED_FIGURES} derivations; entries past that are not drawn.`,
  schema: {
    type: enumOf(BLOCK_TYPES, { required: true, description: "Block form." }),
    title: str(ARTIFACT_LIMITS.titleLength, {
      required: true,
      description: "The conclusion the figures support.",
    }),
    subtitle: str(ARTIFACT_LIMITS.subtitleLength, { description: "Unit and date of the figures." }),
    citationIds: strArray(ARTIFACT_LIMITS.citationIds, ARTIFACT_LIMITS.urlLength, {
      description: "Evidence ids the figures come from, as tools returned them, without brackets.",
    }),
    items: raw({
      ...listSchema(ARTIFACT_LIMITS.timelineItems, { anyOf: [METRIC, EVENT] }),
      description: `metrics: 1 to ${ARTIFACT_LIMITS.metricItems} figures. timeline: 2 to ${ARTIFACT_LIMITS.timelineItems} dated events.`,
    }),
    columns: raw({
      ...listSchema(ARTIFACT_LIMITS.tableColumns, COLUMN),
      description: `table only: 2 to ${ARTIFACT_LIMITS.tableColumns} columns.`,
    }),
    rows: raw({
      ...listSchema(ARTIFACT_LIMITS.tableRows, listSchema(ARTIFACT_LIMITS.tableColumns, CELL)),
      description: "table only: one cell per column in each row.",
    }),
    barColumn: raw({
      type: "integer",
      minimum: 0,
      maximum: ARTIFACT_LIMITS.tableColumns - 1,
      description: "table only: index of a numeric column to draw as bars.",
    }),
  },
  parse: (input): ToolParseResult<BlockInput> => {
    const written = validateBlockInput(input);
    const validation = written.ok
      ? validateBlockInput(withoutTextCitations(written.value))
      : written;
    if (!validation.ok) return toolFailure(validation.code, validation.message);
    return { ok: true, value: validation.value };
  },
  execute: async (deps, input) => {
    const block = resolveBlock(input);
    if (!block) {
      return toolFailure(
        "block-empty",
        "Nothing is left to draw: a figure cannot be computed or the block has too few entries.",
      );
    }
    const artifactId = deps.artifacts.nextArtifactId(block.type);
    if (!deps.artifacts.add({ ...block, id: artifactId })) {
      return toolFailure("block-rejected", "The block could not be added to this answer.");
    }
    const note = blockNote(entryCount(input), entryCount(block));
    return { ok: true, value: { artifactId, type: block.type, note } };
  },
});
