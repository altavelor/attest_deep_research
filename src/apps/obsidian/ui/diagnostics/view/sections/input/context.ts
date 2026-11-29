import { DiagnosticReportV3 } from "../../../report/types";
import {
  BadgeVariant,
  badge,
  callout,
  dataTable,
  dl,
  mono,
  sub,
  tag,
  utilizationBar,
  yesNo,
} from "../../primitives";
import { ReportNode, el } from "../../tree";

function utilizationTone(percent: number): string {
  return percent > 90 ? "danger" : percent > 75 ? "warning" : "success";
}

export function contextNodes(report: DiagnosticReportV3): ReportNode[] {
  const { preflight } = report;
  const budget = preflight.context.budget;
  const limit = budget.limitTokens !== null ? String(budget.limitTokens) : "∞";
  const percent = budget.utilizationPct !== null ? ` (${budget.utilizationPct}%)` : "";
  const nodes: ReportNode[] = [sub("Token budget")];
  if (budget.utilizationPct !== null) {
    nodes.push(utilizationBar(budget.utilizationPct, utilizationTone(budget.utilizationPct)));
  }
  nodes.push(el("p", "dr-budget-label", `${budget.usedTokens} / ${limit} tokens${percent}`));

  if (budget.groups.length > 0) {
    nodes.push(
      dataTable(
        ["Group", "Used tokens", "Allocated", "Included", "Dropped"],
        budget.groups.map((group) => [
          group.name,
          String(group.usedTokens),
          String(group.allocatedTokens ?? "—"),
          String(group.includedItems ?? "—"),
          String(group.droppedItems),
        ]),
      ),
    );
  }

  const { sources } = preflight.context;
  if (sources.length > 0) {
    nodes.push(
      sub("Context sources"),
      dataTable(
        ["Path", "Role", "Status", "Tokens"],
        sources.map((source) => {
          const variant: BadgeVariant =
            source.status === "included"
              ? "success"
              : source.status === "failed"
                ? "danger"
                : "neutral";
          const path = source.path.length > 60 ? `${source.path.slice(0, 57)}…` : source.path;
          return [
            mono(path),
            tag(source.role),
            badge(source.status, variant),
            String(source.includedTokens ?? 0),
          ];
        }),
      ),
    );
  }

  if (preflight.index) {
    const index = preflight.index;
    nodes.push(
      sub("Index"),
      dl([
        ["Status", index.status],
        ["Available", yesNo(index.available)],
        ["Stale", yesNo(index.isStale)],
        ["Indexed files", String(index.indexedFiles)],
      ]),
    );
    if (index.errorMessage) {
      nodes.push(callout("danger", el("strong", undefined, "Error:"), ` ${index.errorMessage}`));
    }
  }
  return nodes;
}
