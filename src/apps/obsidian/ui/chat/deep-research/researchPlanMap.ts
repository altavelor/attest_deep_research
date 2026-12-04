import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { sendsIndexResultsToWeb, type ResearchPlan } from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import { showPlanMapDetails } from "./researchPlanMapDetails";
import { layoutPlanMap } from "./researchPlanMapLayout";
import { numberedPlanBranches, planBranchNumbers } from "./researchPlanRelationships";
import type { PlanViewState } from "./researchPlanViewState";

const SVG_NS = "http://www.w3.org/2000/svg";
let nextMapId = 0;

interface MapActions {
  select(branchId: string | null): void;
  clear(): void;
  openInList(branchId: string): void;
}

/** Renders the independently scrollable schema and updates the selected node and its details. */
export function renderPlanMap(
  parent: HTMLElement,
  plan: ResearchPlan,
  state: PlanViewState,
  t: Translate,
  actions: MapActions,
): () => void {
  const section = parent.createDiv({ cls: "attest-research-plan-map" });
  const id = `attest-plan-map-details-${++nextMapId}`;
  const direction =
    parent.ownerDocument.defaultView?.getComputedStyle(parent).direction === "rtl" ? "rtl" : "ltr";
  const layout = layoutPlanMap(plan, direction);
  if (layout.edges.some((edge) => edge.kind === "wait")) {
    renderWaitLegend(section, direction, t("chat.deepResearch.stage.legendWait"));
  }

  const scroll = section.createDiv({ cls: "attest-research-plan-map__scroll" });
  const canvas = scroll.createDiv({ cls: "attest-research-plan-map__canvas" });
  canvas.setCssProps({
    "--attest-plan-map-width": `${layout.width}px`,
    "--attest-plan-map-height": `${layout.height}px`,
  });
  const refreshEdges = renderEdges(canvas, layout, direction);
  for (const { level, x } of layout.columns) {
    renderHeading(canvas, x, t("chat.deepResearch.stage.title", { number: level + 1 }));
  }
  renderHeading(canvas, layout.report.x, t("chat.deepResearch.schema.final"));
  const nodes = new Map<string | null, HTMLButtonElement>();
  for (const box of layout.nodes) {
    const { branch, number } = box;
    const button = renderNode(canvas, box, id, () => actions.select(branch.branchId));
    const disabled = branch.enabled ? "" : ` · ${t("chat.deepResearch.stage.disabled")}`;
    button.toggleClass("attest-research-plan-map__node--disabled", !branch.enabled);
    button.setAttribute("aria-label", `${number} ${branch.title}${disabled}`);
    button.title = branch.title;
    button.createSpan({ cls: "attest-research-plan-branch__number", text: String(number) });
    button.createSpan({
      cls: "attest-research-plan-map__node-title",
      text: branch.title,
      attr: { dir: "auto" },
    });
    nodes.set(branch.branchId, button);
  }

  const report = renderNode(canvas, layout.report, id, () => actions.select(null));
  report.addClass("attest-research-plan-map__node--report");
  const reportTitle = t("chat.deepResearch.stage.report");
  report.setAttribute("aria-label", reportTitle);
  report.setAttribute("aria-describedby", `${id}-report-subtitle`);
  setIcon(report.createSpan({ attr: { "aria-hidden": "true" } }), "file-text");
  report.createSpan({ text: reportTitle });
  report.createSpan({
    cls: "attest-research-plan-map__report-subtitle",
    text: t("chat.deepResearch.schema.reportSubtitle"),
    attr: { id: `${id}-report-subtitle` },
  });
  nodes.set(null, report);

  const branches = numberedPlanBranches(plan);
  const warned = [...branches.values()].filter(
    ({ branch }) => branch.enabled && sendsIndexResultsToWeb(plan, branch),
  );
  if (warned.length) {
    const warning = renderHandoffWarning(section, t);
    warning.appendText(
      " " +
        t("chat.deepResearch.schema.warningItems", {
          numbers: planBranchNumbers(warned),
        }),
    );
  }
  const details = section.createDiv({
    cls: "attest-research-plan-map__details",
    attr: { role: "region", id },
  });
  const close = () => {
    const active = nodes.get(state.selected);
    actions.clear();
    active?.focus();
  };
  section.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || details.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });

  const refresh = () => {
    const selection = state.reportSelected ? null : (state.selected ?? undefined);
    const related = refreshEdges(selection);
    for (const [id, button] of nodes) {
      button.setAttribute("aria-expanded", String(id === selection));
      button.toggleClass("attest-research-plan-map__node--related", related.has(id));
    }
    showPlanMapDetails(details, plan, branches, state, t, {
      close,
      openInList: actions.openInList,
    });
  };
  refresh();
  return refresh;
}

function renderWaitLegend(parent: HTMLElement, direction: "ltr" | "rtl", label: string): void {
  const legend = parent.createDiv({ cls: "attest-research-plan__legend" });
  const doc = legend.ownerDocument;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "28");
  svg.setAttribute("height", "10");
  svg.setAttribute("viewBox", "0 0 28 10");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  const line = doc.createElementNS(SVG_NS, "path");
  line.setAttribute("d", direction === "rtl" ? "M 28 5 H 6" : "M 0 5 H 22");
  line.setAttribute("stroke-dasharray", "4 4");
  const circle = doc.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", direction === "rtl" ? "4" : "24");
  circle.setAttribute("cy", "5");
  circle.setAttribute("r", "3");
  svg.append(line, circle);
  legend.appendChild(svg);
  legend.appendText(label);
}

function renderHeading(canvas: HTMLElement, x: number, label: string): void {
  canvas
    .createDiv({
      cls: "attest-research-plan-map__column",
      text: label,
    })
    .setCssProps({ "--attest-plan-map-node-x": `${x}px` });
}

type Box = ReturnType<typeof layoutPlanMap>["report"];

function renderNode(
  canvas: HTMLElement,
  { x, y, width, height }: Box,
  controls: string,
  onSelect: () => void,
): HTMLButtonElement {
  const button = canvas.createEl("button", {
    cls: "attest-research-plan-map__node",
    attr: { type: "button", "aria-controls": controls },
  });
  button.setCssProps({
    "--attest-plan-map-node-x": `${x}px`,
    "--attest-plan-map-node-y": `${y}px`,
    "--attest-plan-map-node-width": `${width}px`,
    "--attest-plan-map-node-height": `${height}px`,
  });
  button.addEventListener("click", onSelect);
  return button;
}

function renderEdges(
  canvas: HTMLElement,
  { width, height, edges }: ReturnType<typeof layoutPlanMap>,
  direction: "ltr" | "rtl",
): (selection: string | null | undefined) => ReadonlySet<string | null> {
  const doc = canvas.ownerDocument;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "attest-research-plan-map__drawing");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("aria-hidden", "true");
  const normal = doc.createElementNS(SVG_NS, "g");
  const active = doc.createElementNS(SVG_NS, "g");
  svg.append(normal, active);
  canvas.appendChild(svg);
  const sign = direction === "rtl" ? -1 : 1;
  const paths = edges.map(({ from, to, kind, path, end }) => {
    const element = doc.createElementNS(SVG_NS, "g");
    element.setAttribute(
      "class",
      `attest-research-plan-map__edge attest-research-plan-map__edge--${kind}`,
    );
    const line = doc.createElementNS(SVG_NS, "path");
    line.setAttribute("d", path);
    element.appendChild(line);
    if (kind === "wait") {
      const circle = doc.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", String(end.x));
      circle.setAttribute("cy", String(end.y));
      circle.setAttribute("r", "3");
      element.appendChild(circle);
    } else {
      const arrow = doc.createElementNS(SVG_NS, "path");
      const back = end.x - sign * 6;
      arrow.setAttribute("d", `M ${back} ${end.y - 4} L ${end.x} ${end.y} L ${back} ${end.y + 4}`);
      element.appendChild(arrow);
    }
    normal.appendChild(element);
    return { from, to, element };
  });
  return (selection) => {
    const related = new Set<string | null>();
    for (const { from, to, element } of paths) {
      const selected = selection === from || selection === to;
      if (selected) related.add(selection === from ? to : from);
      element.classList.toggle("attest-research-plan-map__edge--selected", selected);
      element.classList.toggle(
        "attest-research-plan-map__edge--muted",
        selection !== undefined && !selected,
      );
      const group = selected ? active : normal;
      if (element.parentNode !== group) group.appendChild(element);
    }
    return related;
  };
}
