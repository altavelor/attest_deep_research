import { AttentionItem, AttentionSeverity } from "../../report/attention";
import { BadgeVariant, badge, callout, card, muted } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportNode, el, withAttrs } from "../tree";

const VARIANTS: Record<AttentionSeverity, BadgeVariant> = {
  error: "danger",
  warning: "warning",
  info: "neutral",
};

/** Draws the attention card with one callout per item and a count line, or a muted line when nothing needs attention. */
export function attentionNode(items: readonly AttentionItem[]): ReportNode {
  if (items.length === 0) return el("p", undefined, muted("No issues detected."));
  const body = [el("p", "dr-attention-summary", countLine(items)), ...items.map(itemNode)];
  return card("Attention", body, { id: SECTION_IDS.attention }) as ReportNode;
}

function countLine(items: readonly AttentionItem[]): string {
  const count = (severity: AttentionSeverity) =>
    items.filter((item) => item.severity === severity).length;
  const parts = [
    [count("error"), "error", "errors"],
    [count("warning"), "warning", "warnings"],
    [count("info"), "note", "notes"],
  ] as const;
  return parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    .join(" · ");
}

function itemNode(item: AttentionItem): ReportNode {
  return callout(
    VARIANTS[item.severity],
    el("div", "dr-attention-head", el("strong", undefined, item.title), badge(item.code)),
    el("p", "dr-attention-detail", item.detail),
    item.anchor &&
      withAttrs(el("a", "dr-attention-link", "Show details"), { href: `#${item.anchor}` }),
  );
}
