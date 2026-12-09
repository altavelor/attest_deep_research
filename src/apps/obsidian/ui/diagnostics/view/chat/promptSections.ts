import { PromptSectionSpan, SectionChange } from "../../report/chat/types";
import { formatCount } from "../../report/format";
import { badge, lazyDetails, muted } from "../primitives";
import { ReportNode, el } from "../tree";
import { linesNodes } from "./promptLines";

/** Turns a section id into its title: hyphens become spaces and the first letter is upper-cased. */
export function sectionLabel(id: string): string {
  const spaced = id.replaceAll("-", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Draws one closed block per section of a stored prompt, each opening to the text of its section. */
export function spanNodes(spans: readonly PromptSectionSpan[]): ReportNode[] {
  return spans.map((span) =>
    lazyDetails([sectionLabel(span.id), muted(`${formatCount(span.chars)} characters`)], () => [
      el("pre", "dr-prompt-text", span.text),
    ]),
  );
}

/** Draws the sections a turn added or changed with their new lines, then the removed ones and one line naming the unchanged ones. */
export function sectionNodes(changes: readonly SectionChange[]): ReportNode[] {
  const nodes: ReportNode[] = [];
  for (const change of changes) {
    if (change.state === "new" || change.state === "changed") {
      const onlyLost = change.state === "changed" && change.added.length === 0;
      nodes.push(
        el(
          "div",
          "dr-prompt-section",
          el("strong", undefined, sectionLabel(change.id)),
          badge(change.state, change.state === "new" ? "success" : "accent"),
          muted(`${formatCount(change.chars)} characters`),
          onlyLost ? muted("lines removed") : null,
        ),
        ...linesNodes(change.added),
      );
    }
  }
  for (const change of changes) {
    if (change.state === "removed") {
      nodes.push(el("p", "dr-muted", `Removed: ${sectionLabel(change.id)}`));
    }
  }
  const same = changes.filter((change) => change.state === "same");
  if (same.length > 0) {
    nodes.push(
      el("p", "dr-muted", `Unchanged: ${same.map((change) => sectionLabel(change.id)).join(", ")}`),
    );
  }
  return nodes;
}
