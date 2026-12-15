import { SUB_AGENT_FRAMING_OPENING } from "./subAgentFraming";

export type PromptPartKind =
  | "rules"
  | "section"
  | "framing"
  | "task"
  | "objectives"
  | "expected-output"
  | "gaps"
  | "handoff-rules"
  | "handoff"
  | "claims-format"
  | "data-table-format"
  | "source-reading"
  | "language"
  | "hypothesis"
  | "unread-sources"
  | "earlier-runs";

export interface PromptPart {
  kind: PromptPartKind;
  title: string | null;
  text: string;
}

export interface PromptCut {
  at: number;
  kind: PromptPartKind;
  title?: string;
}

export const EARLIER_RUN_HEADINGS = {
  summary: "Session summary:",
  previousResult: "Previous result:",
  partialResult: "Partial result to continue:",
  evidence: "Evidence already collected by earlier runs of this session (",
} as const;

const SECTION_OPENING = "## ";
const SECTION_BOUNDARY = `\n${SECTION_OPENING}`;

/**
 * Splits a system message of a child run into the sub-agent framing, or into the rules before the
 * first heading and one part per section. A text with neither yields no parts.
 */
export function splitSystemPrompt(content: string): PromptPart[] {
  if (content.startsWith(SUB_AGENT_FRAMING_OPENING)) {
    return cutPromptParts(content, [{ at: 0, kind: "framing" }]);
  }
  let at = 0;
  const cuts = splitAtSections(content).map((piece): PromptCut => {
    const cut: PromptCut = piece.startsWith(SECTION_OPENING)
      ? {
          at,
          kind: "section",
          title: piece.slice(SECTION_OPENING.length).split("\n", 1)[0].trim(),
        }
      : { at, kind: "rules" };
    at += piece.length;
    return cut;
  });
  return cuts.some((cut) => cut.kind === "section") ? cutPromptParts(content, cuts) : [];
}

function splitAtSections(content: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (
    let at = content.indexOf(SECTION_BOUNDARY);
    at !== -1;
    at = content.indexOf(SECTION_BOUNDARY, at + 1)
  ) {
    pieces.push(content.slice(start, at + 1));
    start = at + 1;
  }
  pieces.push(content.slice(start));
  return pieces;
}

/**
 * Slices a prompt at ascending positions that start at zero and drops the empty slices, so that the
 * texts of the parts join back to the content.
 */
export function cutPromptParts(content: string, cuts: readonly PromptCut[]): PromptPart[] {
  return cuts
    .map(({ at, kind, title }, index) => ({
      kind,
      title: title ?? null,
      text: content.slice(at, cuts[index + 1]?.at),
    }))
    .filter((part) => part.text !== "");
}
