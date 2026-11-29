import { DiagnosticReportV3 } from "../../../report/types";
import { badge, callout, code, dataTable, dl, sub, tag, yesNo } from "../../primitives";
import { ReportNode, el } from "../../tree";

const CAPABILITY_FLAGS = ["calls", "choiceRequired", "choiceSpecific", "parallelCalls"] as const;
const PROBE_MODES = ["required", "specific", "auto"] as const;

export function modelNodes(report: DiagnosticReportV3): ReportNode[] {
  const { model } = report;
  const capabilities = model.toolCapabilities;
  const rows: Array<[string, ReportNode | string]> = [
    ["Model", model.name || "(unknown)"],
    ["API format", model.apiFormat ?? "(unknown)"],
  ];
  if (model.reasoning) {
    rows.push(
      ["Reasoning protocol", model.reasoning.protocol],
      ["Configured effort", model.reasoning.configuredEffort ?? "—"],
    );
  }
  const nodes: ReportNode[] = [
    sub("Model"),
    dl(rows),
    dataTable(
      ["Capability", "Value", "Provenance"],
      CAPABILITY_FLAGS.map((flag) => [
        flag,
        yesNo(capabilities[flag]),
        badge(capabilities.provenance[flag] ?? "—", "neutral"),
      ]),
    ),
  ];
  if (capabilities.probe) nodes.push(...probeNodes(capabilities.probe, capabilities.calls));
  return nodes;
}

function probeNodes(
  probe: NonNullable<DiagnosticReportV3["model"]["toolCapabilities"]["probe"]>,
  effectiveCalls: boolean,
): ReportNode[] {
  const nodes: ReportNode[] = [
    sub("Probe audit"),
    dl([
      ["Ran at", probe.ranAt],
      ["Model", probe.modelName],
      ["API format", probe.apiFormat],
    ]),
    dataTable(
      ["Mode", "Tools returned"],
      PROBE_MODES.map((mode) => [
        code(mode),
        probe.results[mode].length > 0
          ? el("span", undefined, ...probe.results[mode].map(tag))
          : badge("none", "neutral"),
      ]),
    ),
  ];
  if (probe.rawCapabilities.calls !== effectiveCalls) {
    nodes.push(
      callout(
        "warning",
        el("strong", undefined, "Probe overridden by manual settings."),
        " Probe found ",
        code(`calls=${probe.rawCapabilities.calls}`),
        ", effective value is ",
        code(`calls=${effectiveCalls}`),
        ".",
      ),
    );
  }
  return nodes;
}
