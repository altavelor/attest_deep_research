import { DiagnosticReportV3 } from "../../report/types";
import { ReportSection, reportSections } from "../sectionList";
import { ReportNode, el, withAttrs } from "../tree";

/** Draws the sticky navigation listing only the sections that have content to jump to. */
export function navFromSections(sections: readonly ReportSection[]): ReportNode {
  return withAttrs(
    el(
      "nav",
      "dr-nav",
      el("span", "dr-nav-brand", "Attest"),
      el("span", "dr-nav-label", "Diagnostic report"),
      el(
        "div",
        "dr-nav-anchors",
        ...sections
          .filter((section) => section.node !== null && section.inNav !== false)
          .map((section) =>
            withAttrs(el("a", "dr-nav-anchor", section.label), { href: `#${section.id}` }),
          ),
      ),
    ),
    { "aria-label": "Sections" },
  );
}

export function navNode(report: DiagnosticReportV3): ReportNode {
  return navFromSections(reportSections(report));
}
