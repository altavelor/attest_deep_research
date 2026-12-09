import { formatCount } from "../../report/format";
import { InputChange, PromptChange, SystemPromptEntry, TurnItem } from "../../report/chat/types";
import { badge, lazyDetails, muted, notRecorded, sub } from "../primitives";
import { ElementNode, ReportNode, el } from "../tree";
import { countOf, linesNodes } from "./promptLines";
import { sectionNodes, spanNodes } from "./promptSections";

export { MAX_PROMPT_LINES_SHOWN } from "./promptLines";

const DEEP_RESEARCH_MODE = "deep-research";

/** Draws the start block of the chat: one closed entry per mode holding the system prompt as it was first sent. */
export function systemPromptNodes(entries: readonly SystemPromptEntry[]): ReportNode[] {
  if (entries.length === 0) return [];
  return [
    el(
      "div",
      "dr-prompts",
      sub("System prompts"),
      ...entries.map((entry) =>
        lazyDetails(
          [
            badge(entry.mode, "accent"),
            muted(`as sent in turn ${entry.firstTurn}`),
            muted(`${formatCount(entry.chars)} characters`),
            truncatedBadge(entry.truncatedChars),
          ],
          () =>
            entry.sections ? spanNodes(entry.sections) : [el("pre", "dr-prompt-text", entry.text)],
        ),
      ),
    ),
  ];
}

/** Draws what the turn sent that its mode had not sent before, or a note saying why the prompt is missing. */
export function turnPromptNodes(turn: TurnItem): ReportNode[] {
  const prompt = turn.prompt;
  if (!prompt) {
    return [
      turn.mode === DEEP_RESEARCH_MODE
        ? el("p", "dr-muted", "Prompt not recorded for this Deep Research turn")
        : notRecorded("prompt of this run"),
    ];
  }
  const newLines =
    (prompt.systemChange ? addedCount(prompt.systemChange) : 0) +
    prompt.input.reduce((sum, input) => sum + addedCount(input.change), 0);
  return [
    el(
      "div",
      "dr-prompts",
      lazyDetails(["Prompt of this turn", muted(`+${countOf(newLines, "line")}`)], () => {
        const nodes: ReportNode[] = [];
        const change = prompt.systemChange;
        if (change) {
          nodes.push(
            el(
              "p",
              undefined,
              `System prompt changed: +${countOf(addedCount(change), "line")}, −${countOf(change.removed, "line")}`,
            ),
            ...changeNodes(change),
          );
          if (change.truncated) {
            nodes.push(
              el("p", "dr-muted", "The prompt was cut, so a change beyond the cut can be hidden."),
            );
          }
        }
        if (prompt.history) {
          nodes.push(
            el(
              "p",
              undefined,
              `Chat history carried: ${countOf(prompt.history.messages, "message")} · ${formatCount(prompt.history.chars)} characters (already in the chat)`,
            ),
          );
        }
        prompt.input.forEach((input, index) => nodes.push(...inputNodes(turn, input, index)));
        return nodes;
      }),
    ),
  ];
}

function inputNodes(turn: TurnItem, input: InputChange, index: number): ReportNode[] {
  const fullText = turn.flows.at(-1)?.prompt?.input[index]?.text;
  const change = input.change;
  const nodes: ReportNode[] = [
    el(
      "div",
      "dr-prompt-meta",
      badge(input.role, input.role === "user" ? "accent" : "neutral"),
      muted(`${formatCount(input.chars)} characters`),
      truncatedBadge(input.truncatedChars),
      muted(
        input.first
          ? "first prompt of this mode"
          : `+${countOf(addedCount(change), "new line")} · ${formatCount(change.same)} same as the previous turn`,
      ),
    ),
    ...changeNodes(change),
  ];
  if (fullText !== undefined) {
    nodes.push(
      lazyDetails([`Full text · ${formatCount(input.chars)} characters`], () => [
        el("pre", "dr-prompt-text", fullText),
      ]),
    );
  }
  return nodes;
}

/** Counts the lines a change adds as its section rows list them, or as the whole text does when it has no sections. */
function addedCount(change: PromptChange): number {
  return change.sections
    ? change.sections.reduce((sum, section) => sum + section.added.length, 0)
    : change.added.length;
}

function changeNodes(change: PromptChange): ReportNode[] {
  return change.sections ? sectionNodes(change.sections) : linesNodes(change.added);
}

function truncatedBadge(truncatedChars: number | undefined): ElementNode | null {
  return truncatedChars === undefined
    ? null
    : badge(`+${formatCount(truncatedChars)} truncated`, "warning");
}
