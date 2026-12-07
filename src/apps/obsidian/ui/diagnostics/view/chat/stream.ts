import type { Translate } from "@adapters/i18n";
import { BaselineItem, CompactionItem, SettingsItem, StreamItem } from "../../report/chat/types";
import { dl } from "../primitives";
import { ElementNode, ReportNode, el } from "../tree";
import { baselineRows, settingChangeText } from "./settingLabels";
import { clockOf } from "./time";
import { turnNode } from "./turn";

/** Draws the stream in order: baselines, settings changes, compactions and turns. */
export function streamNodes(stream: readonly StreamItem[], t?: Translate): ReportNode[] {
  return stream.map((item) => {
    switch (item.kind) {
      case "baseline":
        return baselineRow(item);
      case "settings":
        return settingsRow(item);
      case "compaction":
        return compactionRow(item);
      case "turn":
        return turnNode(item, t);
    }
  });
}

function rowHead(at: string, title: string): ElementNode {
  return el(
    "div",
    "dr-row-head",
    el("span", "dr-mono", clockOf(at)),
    el("strong", undefined, title),
  );
}

function baselineRow({ at, values }: BaselineItem): ElementNode {
  return el(
    "div",
    "dr-row dr-row-settings",
    rowHead(at, "Settings at start of recording"),
    dl(baselineRows(values)),
  );
}

function settingsRow({ at, changes }: SettingsItem): ElementNode {
  return el(
    "div",
    "dr-row dr-row-settings",
    rowHead(at, "You changed"),
    el("ul", "dr-list", ...changes.map((change) => el("li", undefined, settingChangeText(change)))),
  );
}

function compactionRow(item: CompactionItem): ElementNode {
  const count = `${item.compactedCount} message${item.compactedCount === 1 ? "" : "s"} summarised`;
  const origin = item.fromMarker ? " · from the saved marker" : "";
  return el(
    "div",
    "dr-row dr-row-compaction",
    rowHead(item.at, `History compacted · ${count}${origin}`),
  );
}
