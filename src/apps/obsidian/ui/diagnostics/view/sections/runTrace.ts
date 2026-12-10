import { readToolFailureFields } from "@core/agent";
import { ThinkingLoopRound, RunFlow } from "../../report/types";
import {
  extractResultHint,
  formatCount,
  isEmptySearchResult,
  isNoteworthyRound,
  reasoningChars,
  toolCallSummary,
} from "../../report/format";
import { BadgeVariant, badge, card, code, joined, muted } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportChild, ReportNode, el, withAttrs } from "../tree";

const ARGS_PREVIEW_CHARS = 160;

/** Draws the run trace card with one collapsible block per tool-loop round, or null when no round ran. */
export function runTraceNode(report: RunFlow): ReportNode | null {
  const loop = report.reasoning.thinkingLoop;
  if (!loop || loop.rounds.length === 0) return null;
  return card(
    "Run trace",
    loop.rounds.map((round, index) => roundNode(round, loop.stopReasons[index])),
    { id: SECTION_IDS.runTrace },
  );
}

function roundNode(round: ThinkingLoopRound, stopReason: string | undefined): ReportNode {
  const phaseVariant: BadgeVariant =
    round.phase === "bootstrap" ? "accent" : round.phase === "repair" ? "warning" : "neutral";
  const thought = reasoningChars(round);
  const node = el(
    "details",
    "dr-trace-round",
    el(
      "summary",
      "dr-trace-summary",
      el("strong", undefined, `R${round.round}`),
      badge(round.phase, phaseVariant),
      el("span", undefined, toolCallSummary(round.toolCalls)),
      thought > 0 && el("span", undefined, `💭 ${formatCount(thought)}`),
      round.hadTextOutput && el("span", undefined, "✍ text"),
      stopReason && muted(stopReason),
    ),
    el(
      "div",
      "dr-trace-body",
      promptDeltaNode(round),
      ...round.toolCalls.map(toolCallNode),
      round.hadTextOutput &&
        el(
          "div",
          "dr-trace-text",
          `✍ text output${round.classification ? ` → ${round.classification}` : ""}`,
        ),
    ),
  );
  return isNoteworthyRound(round) ? withAttrs(node, { open: "" }) : node;
}

function promptDeltaNode(round: ThinkingLoopRound): ReportNode | null {
  const delta = round.promptDelta;
  if (!delta || delta.messages.length === 0) return null;
  const totalChars = delta.messages.reduce((sum, message) => sum + message.chars, 0);
  const label =
    `Prompt Δ · ${delta.messages.length} message(s) · ${formatCount(totalChars)} chars` +
    `${delta.viaContinuation ? " · continuation" : ""} · toolChoice ${delta.toolChoice}`;
  return el(
    "details",
    "dr-trace-prompt",
    el("summary", undefined, label),
    ...delta.messages.map((message) => {
      const meta: ReportChild[] = [
        badge(message.role, message.role === "user" ? "accent" : "neutral"),
        `${formatCount(message.chars)} chars`,
        message.toolCallId ? el("span", undefined, "call ", code(message.toolCallId)) : null,
        message.toolCallNames?.length
          ? el(
              "span",
              undefined,
              "calls: ",
              joined(
                message.toolCallNames.map((name) => code(name)),
                " ",
              ),
            )
          : null,
        message.truncatedChars
          ? badge(`+${formatCount(message.truncatedChars)} truncated`, "warning")
          : null,
      ];
      return el(
        "div",
        "dr-round-call",
        joined(meta, " · "),
        message.content && el("pre", "dr-args-pre", message.content),
      );
    }),
  );
}

function toolCallNode(call: ThinkingLoopRound["toolCalls"][number]): ReportNode {
  const empty = isEmptySearchResult(call);
  const status = call.status === "failed" ? "✗" : empty ? "∅" : "✓";
  const stateClass = call.status === "failed" ? "dr-is-failed" : empty ? "dr-is-empty" : "dr-is-ok";
  const args = JSON.stringify(call.arguments) ?? "{}";
  const preview = args.length > ARGS_PREVIEW_CHARS ? `${args.slice(0, ARGS_PREVIEW_CHARS)}…` : args;
  const hint = empty ? extractResultHint(call) : null;
  const failure = failureText(call);
  return el(
    "div",
    `dr-trace-call ${stateClass}`,
    el("span", "dr-trace-status", status),
    code(call.name),
    call.resultBytes !== undefined && muted(`${formatCount(call.resultBytes)} B`),
    failure && code(failure),
    call.reason && badge(call.reason, "warning"),
    args !== "{}" && el("span", "dr-trace-args", preview),
    hint && el("div", "dr-trace-hint", `⤷ ${hint}`),
  );
}

function failureText(call: ThinkingLoopRound["toolCalls"][number]): string | undefined {
  const { errorCode, errorStatus, errorContentType } = readToolFailureFields(call);
  const parts = [
    errorCode === call.reason ? undefined : errorCode,
    errorStatus,
    errorContentType,
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join(" ") : undefined;
}
