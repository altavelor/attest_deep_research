import {
  artifactMarker,
  artifactMarkerId,
  removeArtifactMarkers,
  REPORT_CHART_ID_PREFIX,
  splitArtifactMarkers,
  type AnswerArtifact,
} from "@core/media";
import { markdownBlockLines } from "../markdownBlockLines";
import {
  ANSWER_FIGURE_FENCE,
  figureReader,
  type FigureResolver,
  type FigureState,
} from "./answerFigures";
import { answerBlockFallback } from "./answerBlockFallback";
import { readReportBlock, type ReportBlockChecks } from "./reportBlockContent";
import { MAX_REPORT_BLOCK_CHARS, stripReportFences, type ReportFenceReader } from "./reportFences";

export { MAX_REPORT_BLOCK_CHARS };
import { groundingOf, UNCHECKED_FIGURES } from "./reportGrounding";

export const REPORT_CHART_FENCE = "attest-chart";
export const REPORT_BLOCK_FENCE = "attest-block";
export const MAX_REPORT_BLOCKS = 6;

const PLAIN_JSON_FENCE = "json";
const BLOCK_TYPES: readonly unknown[] = ["metrics", "timeline", "table"];
const MARKER_CANDIDATE = /^[%[]/u;
const JSON_STRING = /"(?:\\.|[^"\\])*"/gu;
const JSON_NUMBER = /\d+(?:\.\d+)?/gu;

export interface ReportBlockData {
  texts: string[];
  numbers: string[];
  citationIds: string[];
}

export interface ExtractedBlocks {
  markdown: string;
  blocks: AnswerArtifact[];
  rejected: number;
}

/**
 * Removes the writer's chart and block fences and admits only bounded artifacts with grounded
 * figures. An accepted top-level fence leaves a marker line or its fallback table where it stood,
 * and a nested fallback table follows its list or quote; typed marker lines are removed first.
 */
export function extractReportBlocks(
  markdown: string,
  groundingTexts: readonly string[],
  resolveCitations: ReportBlockChecks["resolveCitations"] = () => [],
): ExtractedBlocks {
  return extractFences(markdown, {
    grounding: groundingOf(groundingTexts),
    resolveCitations,
  });
}

/**
 * Turns the chart and block fences of a chat answer into artifacts. Figures are not checked against
 * sources, as for chat charts, and cited ids stay as written for the source registry to resolve.
 * A fence that cannot be drawn leaves its entries as a table. Image figure fences become one-image
 * galleries only when a resolver is given; without one the fence is removed.
 */
export function extractAnswerBlocks(markdown: string, figures?: FigureResolver): ExtractedBlocks {
  return extractFences(
    markdown,
    {
      grounding: UNCHECKED_FIGURES,
      resolveCitations: (ids) => [...ids],
      fallback: answerBlockFallback,
    },
    figures,
  );
}

/** Removes chart, block and figure fences, an unclosed one too, from an answer that is still streaming. */
export function hideBlockFences(markdown: string): string {
  const hidden: ReportFenceReader = { read: () => "" };
  return stripReportFences(
    markdown,
    new Map([
      [REPORT_CHART_FENCE, hidden],
      [REPORT_BLOCK_FENCE, hidden],
      [ANSWER_FIGURE_FENCE, hidden],
    ]),
  );
}

/**
 * Keeps the block markers only when the cleaned text holds exactly the markers block extraction
 * placed, in the same order. When a later pass turned other text into a marker, every marker is
 * removed and the blocks are drawn after the text.
 */
export function keepingPlacedMarkers(markdown: string, extracted: string): string {
  const placed = splitArtifactMarkers(extracted).ids;
  const found = splitArtifactMarkers(markdown).ids;
  const same = found.length === placed.length && found.every((id, index) => id === placed[index]);
  return same ? markdown : removeArtifactMarkers(markdown);
}

function extractFences(
  markdown: string,
  checks: ReportBlockChecks,
  figures: FigureResolver = () => undefined,
): ExtractedBlocks {
  const blocks: AnswerArtifact[] = [];
  let considered = 0;
  let rejected = 0;
  const reader = (kind: "chart" | "block"): ReportFenceReader => ({
    maxBodyChars: MAX_REPORT_BLOCK_CHARS,
    read(body) {
      const id = `${REPORT_CHART_ID_PREFIX}${blocks.length + 1}`;
      const block =
        body !== undefined && considered < MAX_REPORT_BLOCKS
          ? readReportBlock(kind, body, id, checks)
          : undefined;
      considered += 1;
      if (!block) {
        rejected += 1;
        const table = body === undefined ? undefined : checks.fallback?.(body);
        return table ? { lasting: `\n${table}\n\n` } : undefined;
      }
      if ("table" in block) return { lasting: `\n${block.table}\n\n` };
      blocks.push(block);
      return `\n${artifactMarker(block.id)}\n\n`;
    },
  });
  const chartReader = reader("chart");
  const blockReader = reader("block");
  const state: FigureState = {
    accepted: 0,
    nextId: () => `${REPORT_CHART_ID_PREFIX}${blocks.length + 1}`,
    push: (artifact) => blocks.push(artifact),
  };
  const stripped = stripReportFences(
    removeForgedMarkers(markdown),
    new Map([
      [REPORT_CHART_FENCE, chartReader],
      [REPORT_BLOCK_FENCE, blockReader],
      [PLAIN_JSON_FENCE, plainJsonReader(chartReader, blockReader)],
      [
        ANSWER_FIGURE_FENCE,
        { maxBodyChars: MAX_REPORT_BLOCK_CHARS, ...figureReader(figures, state) },
      ],
    ]),
  );
  return { markdown: stripped, blocks, rejected };
}

/**
 * Reads a fence the writer labelled json as a block or a chart when its body has the shape of one,
 * and keeps it as written when it has another shape or cannot be drawn.
 */
function plainJsonReader(chart: ReportFenceReader, block: ReportFenceReader): ReportFenceReader {
  return {
    maxBodyChars: MAX_REPORT_BLOCK_CHARS,
    read(body) {
      const reader = body === undefined ? undefined : readerOfShape(body, chart, block);
      return reader?.read(body) ?? { keep: true };
    },
  };
}

function readerOfShape(
  body: string,
  chart: ReportFenceReader,
  block: ReportFenceReader,
): ReportFenceReader | undefined {
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  const { type, chartType, series } = content as Record<string, unknown>;
  if (BLOCK_TYPES.includes(type)) return block;
  return typeof chartType === "string" && Array.isArray(series) ? chart : undefined;
}

/**
 * Reads what the chart and block fences of a report text state: their strings, their numbers as
 * written and the ids they cite, including a fence labelled json that holds the shape of one. A body
 * that is unclosed, too long or not JSON is skipped.
 */
export function readReportBlockData(markdown: string): ReportBlockData[] {
  const found: ReportBlockData[] = [];
  const reader: ReportFenceReader = {
    maxBodyChars: MAX_REPORT_BLOCK_CHARS,
    read(body) {
      const data = body === undefined ? undefined : blockData(body);
      if (data) found.push(data);
    },
  };
  stripReportFences(
    markdown,
    new Map([
      [REPORT_CHART_FENCE, reader],
      [REPORT_BLOCK_FENCE, reader],
      [PLAIN_JSON_FENCE, plainJsonReader(reader, reader)],
    ]),
  );
  return found;
}

function blockData(body: string): ReportBlockData | undefined {
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return undefined;
  }
  const texts: string[] = [];
  const citationIds: string[] = [];
  const unitFactors: string[] = [];
  const pending: [unknown, string[]][] = [[content, texts]];
  for (let index = 0; index < pending.length; index += 1) {
    const [value, into] = pending[index];
    if (typeof value === "string") into.push(value);
    if (typeof value !== "object" || value === null) continue;
    const { op, inputs } = value as { op?: unknown; inputs?: unknown };
    if (op === "scale" && Array.isArray(inputs)) unitFactors.push(String(inputs[1]));
    for (const [key, entry] of Object.entries(value)) {
      pending.push([entry, key === "citationIds" ? citationIds : into]);
    }
  }
  const numbers: string[] = body.replace(JSON_STRING, " ").match(JSON_NUMBER) ?? [];
  for (const factor of unitFactors) {
    const at = numbers.indexOf(factor);
    if (at >= 0) numbers.splice(at, 1);
  }
  return { texts, numbers, citationIds };
}

/** Drops top-level lines outside code that would read as a marker once citation tokens are gone. */
function removeForgedMarkers(markdown: string): string {
  let kept = "";
  let copied = 0;
  for (const line of markdownBlockLines(markdown)) {
    if (line.container !== 0 || line.kind === "fenced") continue;
    if (!MARKER_CANDIDATE.test(line.content)) continue;
    if (artifactMarkerId(withoutBracketGroups(line.content)) === undefined) continue;
    kept += markdown.slice(copied, line.start);
    copied = line.end;
  }
  return kept + markdown.slice(copied);
}

/**
 * Deletes bracket groups at any depth and the link destination right after each, in one pass. An
 * unclosed group runs to the end of the text.
 */
function withoutBracketGroups(text: string): string {
  let kept = "";
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "[") depth += 1;
    else if (depth === 0) kept += character;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) index = destinationEnd(text, index + 1) - 1;
    }
  }
  return kept;
}

/** Finds the end of a parenthesised link destination; the scan stops at a space or a bracket. */
function destinationEnd(text: string, start: number): number {
  if (text[start] !== "(") return start;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") index += 1;
    else if (/[\s[\]]/u.test(character)) return start;
    else if (character === "(") depth += 1;
    else if (character === ")" && --depth === 0) return index + 1;
  }
  return start;
}
