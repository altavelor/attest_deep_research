import type { Translate } from "@adapters/i18n";
import { headerMetrics } from "../../report/headerMetrics";
import { formatCount, formatDuration } from "../../report/format";
import { RunFlow } from "../../report/types";
import { SettingChange, TurnItem } from "../../report/chat/types";
import {
  BadgeVariant,
  badge,
  classToken,
  joined,
  lazyDetails,
  muted,
  notRecorded,
} from "../primitives";
import { reportSections } from "../sectionList";
import { ElementNode, ReportNode, compact, el, isTextNode, withAttrs, withLazy } from "../tree";
import { turnPromptNodes } from "./prompt";
import { runSettingsRows, settingChangeText } from "./settingLabels";

const DROPPED_ATTRIBUTES: ReadonlySet<string> = new Set(["id", "aria-controls"]);
const NEXT_RUN_CHANGE = "(applies to the next run)";
const PLAN_MODE_CHANGE = "(may affect the running research)";

/** Draws a turn: an expandable row whose flows are built when it is first opened, or a plain row when the turn saved no flow. */
export function turnNode(turn: TurnItem, t?: Translate): ElementNode {
  const summary = [
    el("span", "dr-turn-number", `#${turn.number}`),
    el("span", "dr-turn-question", turn.question),
    el("span", "dr-turn-facts", ...turnFacts(turn)),
  ];
  const bad = turn.status === "failed" || turn.errors > 0;
  const cls = `dr-turn dr-turn-${classToken(turn.status)}${bad ? " dr-turn-bad" : ""}`;
  if (turn.flows.length === 0) return el("div", `${cls} dr-turn-bare`, ...summary);
  return lazyDetails(summary, () => turnBody(turn, t), { cls });
}

function turnFacts(turn: TurnItem): ReportNode[] {
  const facts: ReportNode[] = [];
  if (turn.mode) facts.push(badge(turn.mode, "accent"));
  if (turn.durationMs > 0) facts.push(muted(formatDuration(turn.durationMs)));
  if (turn.inputTokens + turn.outputTokens > 0) {
    facts.push(
      muted(`${formatCount(turn.inputTokens)} / ${formatCount(turn.outputTokens)} tokens`),
    );
  }
  facts.push(...issueBadges(turn));
  return facts;
}

function issueBadges(turn: TurnItem): ElementNode[] {
  const badges: ElementNode[] = [];
  if (turn.status === "no-diagnostics") return [muted("No diagnostics saved")];
  if (turn.status !== "completed") badges.push(badge(turn.status, statusVariant(turn.status)));
  if (turn.errors > 0) badges.push(badge(countText(turn.errors, "error"), "danger"));
  if (turn.warnings > 0) badges.push(badge(countText(turn.warnings, "warning"), "warning"));
  if (badges.length === 0) badges.push(badge("ok", "success"));
  return badges;
}

function statusVariant(status: TurnItem["status"]): BadgeVariant {
  return status === "failed" ? "danger" : "neutral";
}

function countText(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function turnBody(turn: TurnItem, t?: Translate): ReportNode[] {
  const nodes: ReportNode[] = [];
  nodes.push(
    turn.settings
      ? el(
          "p",
          "dr-ran-with",
          el("strong", undefined, "Ran with "),
          joined(
            runSettingsRows(turn.settings).map(([label, value]) => `${label}: ${value}`),
            " · ",
          ),
        )
      : notRecorded("settings of this run"),
  );
  for (const change of turn.during) nodes.push(duringLine(change));
  nodes.push(...turnPromptNodes(turn));
  turn.flows.forEach((flow, index) => {
    if (turn.flows.length > 1) nodes.push(el("h4", "dr-sub", `Run ${index + 1}`));
    nodes.push(...flowNodes(flow, t));
  });
  return nodes;
}

function duringLine(change: SettingChange): ElementNode {
  const note = change.field === "researchPlanMode" ? PLAN_MODE_CHANGE : NEXT_RUN_CHANGE;
  return el("p", "dr-during", `You changed ${settingChangeText(change)} ${note}`);
}

/** Draws one run flow: its metric strip and every section of the run report, without the report header, navigation or in-page anchors. */
export function flowNodes(flow: RunFlow, t?: Translate): ReportNode[] {
  const metrics = headerMetrics(flow);
  const strip =
    metrics.length > 0 &&
    el(
      "div",
      "dr-metrics",
      ...metrics.map((metric) =>
        el(
          "div",
          "dr-metric",
          el("span", undefined, metric.label),
          el("strong", undefined, metric.value),
        ),
      ),
    );
  const sections = reportSections(flow, t).map((section) => section.node);
  return stripAnchors(compact([strip, ...sections]));
}

/** Rebuilds the nodes without `id` and `aria-controls` attributes and with each link turned into a span, so several flows can share one document. */
export function stripAnchors(nodes: readonly ReportNode[]): ReportNode[] {
  return nodes.map(stripNode);
}

function stripNode(node: ReportNode): ReportNode {
  if (isTextNode(node)) return node;
  const children = node.children.map(stripNode);
  if (node.tag === "a") return el("span", node.cls, ...children);
  const kept = Object.entries(node.attrs ?? {}).filter(([name]) => !DROPPED_ATTRIBUTES.has(name));
  const element = el(node.tag, node.cls, ...children);
  const attributed = kept.length > 0 ? withAttrs(element, Object.fromEntries(kept)) : element;
  const lazy = node.lazy;
  return lazy ? withLazy(attributed, () => stripAnchors(lazy())) : attributed;
}
