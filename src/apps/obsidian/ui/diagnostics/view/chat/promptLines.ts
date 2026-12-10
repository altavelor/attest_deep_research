import { formatCount } from "../../report/format";
import { ReportNode, el } from "../tree";

export const MAX_PROMPT_LINES_SHOWN = 200;

/** Draws the lines as one scrollable block cut at the line cap, with a muted note counting the lines left out. */
export function linesNodes(lines: readonly string[]): ReportNode[] {
  if (lines.length === 0) return [];
  const nodes: ReportNode[] = [
    el("pre", "dr-prompt-text", lines.slice(0, MAX_PROMPT_LINES_SHOWN).join("\n")),
  ];
  if (lines.length > MAX_PROMPT_LINES_SHOWN) {
    nodes.push(
      el("p", "dr-muted", `+${countOf(lines.length - MAX_PROMPT_LINES_SHOWN, "more line")}`),
    );
  }
  return nodes;
}

/** Words a count with its noun, adding an "s" unless the count is one. */
export function countOf(count: number, noun: string): string {
  return `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;
}
