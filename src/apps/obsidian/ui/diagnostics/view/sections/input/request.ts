import { RunFlow } from "../../../report/types";
import { webRequestsNode, webSourceSelectionNode, webSourceSelectionsNode } from "../../webSources";
import {
  BadgeVariant,
  badge,
  bulletList,
  callout,
  code,
  dataTable,
  dl,
  joined,
  mono,
  sub,
  tag,
} from "../../primitives";
import { ReportNode, el } from "../../tree";

export function policyNodes(report: RunFlow): ReportNode[] {
  const { request } = report;
  const { thinkingPolicy } = request;
  return [
    sub("Thinking policy"),
    dl([
      ["Search mode", request.searchMode],
      ["Policy reason", code(thinkingPolicy.policyReason)],
      [
        "Bootstrap choice",
        thinkingPolicy.bootstrapChoice
          ? code(JSON.stringify(thinkingPolicy.bootstrapChoice))
          : badge("none", "neutral"),
      ],
      [
        "Required tools",
        thinkingPolicy.requiredTools.length > 0
          ? el("span", undefined, ...thinkingPolicy.requiredTools.map(tag))
          : badge("none", "neutral"),
      ],
    ]),
  ];
}

export function retrievalNodes(report: RunFlow): ReportNode[] {
  const retrieval = report.request.retrieval;
  if (!retrieval) return [];
  const nodes: ReportNode[] = [];
  if (retrieval.queryVariants.length > 0) {
    nodes.push(sub("Query variants"), bulletList(retrieval.queryVariants));
  }
  if (retrieval.rankedChunks.length > 0) {
    nodes.push(
      sub("Ranked chunks"),
      dataTable(
        ["#", "ID", "Path", "Score", "Status"],
        retrieval.rankedChunks.map((chunk) => {
          const variant: BadgeVariant =
            chunk.status === "included"
              ? "success"
              : chunk.status === "dropped"
                ? "warning"
                : "neutral";
          const id = chunk.id.length > 12 ? `${chunk.id.slice(0, 12)}…` : chunk.id;
          return [
            String(chunk.rank),
            mono(id),
            mono(chunk.path),
            chunk.score === undefined ? "—" : chunk.score.toFixed(3),
            el(
              "span",
              undefined,
              badge(chunk.status, variant),
              chunk.dropReason && tag(chunk.dropReason),
            ),
          ];
        }),
      ),
    );
  }
  return nodes;
}

export function webNodes(report: RunFlow): ReportNode[] {
  const { web } = report.request;
  const thinkingSelections = webSourceSelectionsNode(
    report.request.webSourceSelections,
    report.request.omittedWebSourceSelections,
  );
  const requests = webRequestsNode(report.request.webRequests ?? web?.providerRequests);
  if (!web) return [thinkingSelections, requests].filter((node) => node !== null);
  const included = web.results.filter((result) => result.status === "included").length;
  const dropped = web.results.filter((result) => result.status === "dropped").length;
  const nodes: (ReportNode | null)[] = [
    sub("Web search (preflight)"),
    dl([
      ["Query strategy", badge(web.queryStrategy, "neutral")],
      ["Queries", joined(web.queries.map((query) => code(query)))],
      ["Results", `${included} included / ${dropped} dropped of ${web.results.length}`],
      ["Prompt tokens", String(web.finalPrompt.usedTokens)],
    ]),
    webSourceSelectionNode(report.request.webSourceSelection),
    thinkingSelections,
    requests,
  ];
  return nodes.filter((node): node is ReportNode => node !== null);
}

export function warningNodes(report: RunFlow): ReportNode[] {
  const { warnings } = report.preflight;
  if (warnings.length === 0) return [];
  return [sub("Warnings"), callout("warning", bulletList(warnings))];
}
