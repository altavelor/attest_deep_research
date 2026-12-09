import { formatCount } from "../../report/format";
import { InputChange, SystemPromptEntry, TurnItem } from "../../report/chat/types";
import { badge, lazyDetails, muted, notRecorded, sub } from "../primitives";
import { ElementNode, ReportNode, el } from "../tree";

export const MAX_PROMPT_LINES_SHOWN = 200;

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
          () => [el("pre", "dr-prompt-text", entry.text)],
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
    (prompt.systemChange?.added.length ?? 0) +
    prompt.input.reduce((sum, input) => sum + input.change.added.length, 0);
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
              `System prompt changed: +${countOf(change.added.length, "line")}, −${countOf(change.removed, "line")}`,
            ),
            ...linesNodes(change.added),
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
          : `+${countOf(change.added.length, "new line")} · ${formatCount(change.same)} same as the previous turn`,
      ),
    ),
    ...linesNodes(change.added),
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

function linesNodes(lines: readonly string[]): ReportNode[] {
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

function truncatedBadge(truncatedChars: number | undefined): ElementNode | null {
  return truncatedChars === undefined
    ? null
    : badge(`+${formatCount(truncatedChars)} truncated`, "warning");
}

function countOf(count: number, noun: string): string {
  return `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;
}
