import {
  artifactMarker,
  artifactMarkerId,
  REPORT_CHART_ID_PREFIX,
  type AnswerArtifact,
} from "@core/media";
import { markdownBlockLines } from "../markdownBlockLines";
import { readReportBlock, type ReportBlockChecks } from "./reportBlockContent";
import { stripReportFences, type ReportFenceReader } from "./reportFences";
import { groundingOf } from "./reportGrounding";

export const REPORT_CHART_FENCE = "attest-chart";
export const REPORT_BLOCK_FENCE = "attest-block";
export const MAX_REPORT_BLOCKS = 6;
export const MAX_REPORT_BLOCK_CHARS = 8_000;

const MARKER_CANDIDATE = /^[%[]/u;

/**
 * Removes the writer's chart and block fences and admits only bounded artifacts with grounded
 * figures. An accepted top-level fence leaves a marker line or its fallback table where it stood,
 * and a nested fallback table follows its list or quote; typed marker lines are removed first.
 */
export function extractReportBlocks(
  markdown: string,
  groundingTexts: readonly string[],
  resolveCitations: ReportBlockChecks["resolveCitations"] = () => [],
): { markdown: string; blocks: AnswerArtifact[]; rejected: number } {
  const blocks: AnswerArtifact[] = [];
  let considered = 0;
  let rejected = 0;
  const checks = { grounding: groundingOf(groundingTexts), resolveCitations };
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
        return;
      }
      if ("table" in block) return { lasting: `\n${block.table}\n\n` };
      blocks.push(block);
      return `\n${artifactMarker(block.id)}\n\n`;
    },
  });
  const stripped = stripReportFences(
    removeForgedMarkers(markdown),
    new Map([
      [REPORT_CHART_FENCE, reader("chart")],
      [REPORT_BLOCK_FENCE, reader("block")],
    ]),
  );
  return { markdown: stripped, blocks, rejected };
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
