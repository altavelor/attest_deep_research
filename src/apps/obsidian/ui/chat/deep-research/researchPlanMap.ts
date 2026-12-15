import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { sendsIndexResultsToWeb, type ResearchPlan } from "@core/research/deepResearch";
import { finalTitle, type FinalNode } from "./researchPlanFinalNodes";
import { PLAN_FINAL_ICONS, type PlanFinalStage, type PlanFlow } from "./researchPlanFlow";
import type { PlanLiveStatus } from "./researchLiveStatus";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import type { PlanMapStatus } from "./researchPlanMapStatus";
import { showPlanMapDetails } from "./researchPlanMapDetails";
import { layoutPlanMap, type MapNodeBox } from "./researchPlanMapLayout";
import {
  numberedPlanBranches,
  planBranchNumbers,
  type PlanBranchNode,
} from "./researchPlanRelationships";
import type { PlanViewState } from "./researchPlanViewState";

const SVG_NS = "http://www.w3.org/2000/svg";
let nextMapId = 0;

export interface MapActions {
  selectBranch: (branchId: string) => void;
  selectMarker(marker: NonNullable<PlanViewState["marker"]>): void;
  clear(): void;
  openInList: (branchId: string) => void;
}

export type { PlanMapStatus };

interface MapPresentation {
  completed?: ReadonlySet<string>;
  branchStatus?(branchId: string): PlanMapStatus;
  finalStatus?(stage: PlanFinalStage, round?: number): PlanMapStatus;
  renderWarning?(section: HTMLElement): void;
  renderDetails(panel: HTMLElement, close: () => void): void;
}

/** Renders the active plan's schema, warnings and selected details. */
export function renderPlanMap(
  parent: HTMLElement,
  plan: ResearchPlan,
  flow: PlanFlow,
  state: PlanViewState,
  t: Translate,
  actions: MapActions,
  live?: PlanLiveStatus,
): () => void {
  const branches = numberedPlanBranches(plan);
  return renderPlanMapWithDetails(parent, plan, flow, state, t, actions, {
    ...(live
      ? {
          branchStatus: (branchId: string) => live.branchStatus(branchId),
          finalStatus: (stage: PlanFinalStage, round?: number) => live.finalStatus(stage, round),
        }
      : {}),
    renderWarning(section) {
      const warned = [...branches.values()].filter(
        ({ branch }) => branch.enabled && sendsIndexResultsToWeb(plan, branch),
      );
      if (!warned.length) return;
      const warning = renderHandoffWarning(section, t);
      warning.appendText(
        " " + t("chat.deepResearch.schema.warningItems", { numbers: planBranchNumbers(warned) }),
      );
    },
    renderDetails(panel, close) {
      showPlanMapDetails(
        panel,
        plan,
        branches,
        flow,
        state,
        t,
        { close, openInList: actions.openInList },
        live,
      );
    },
  });
}

/** Renders the scrollable map and keeps the selected node and its details in sync. */
export function renderPlanMapWithDetails(
  parent: HTMLElement,
  plan: { branches: readonly PlanBranchNode[]; reportOutline: readonly string[] },
  flow: Pick<PlanFlow, "checkpoints" | "hypothesisCycles" | "reviewRounds">,
  state: PlanViewState,
  t: Translate,
  actions: MapActions,
  presentation: MapPresentation,
): () => void {
  const section = parent.createDiv({ cls: "attest-research-plan-map" });
  const id = `attest-plan-map-details-${++nextMapId}`;
  const direction =
    parent.ownerDocument.defaultView?.getComputedStyle(parent).direction === "rtl" ? "rtl" : "ltr";
  const layout = layoutPlanMap(plan, direction, flow, presentation.completed);
  if (layout.edges.some((edge) => edge.kind === "wait")) {
    renderWaitLegend(section, direction, t("chat.deepResearch.stage.legendWait"));
  }

  const scroll = section.createDiv({ cls: "attest-research-plan-map__scroll" });
  scroll.addEventListener("scroll", () => {
    state.schemaScrollLeft = scroll.scrollLeft;
  });
  const canvas = scroll.createDiv({ cls: "attest-research-plan-map__canvas" });
  canvas.setCssProps({
    "--attest-plan-map-width": `${layout.width}px`,
    "--attest-plan-map-height": `${layout.height}px`,
  });
  const refreshEdges = renderEdges(canvas, layout, direction);
  const controls = new Map<string | number, HTMLButtonElement>();
  const renderBranchNode = (box: (typeof layout.nodes)[number]): void => {
    const { branch, number } = box;
    const button = renderNode(canvas, box, id, () => actions.selectBranch(branch.branchId));
    const status = presentation.branchStatus?.(branch.branchId);
    const label = status?.label ?? (branch.enabled ? "" : t("chat.deepResearch.stage.disabled"));
    button.toggleClass("attest-research-plan-map__node--disabled", !branch.enabled);
    button.setAttribute("aria-label", `${number} ${branch.title}${label ? ` · ${label}` : ""}`);
    button.title = branch.title;
    button.createSpan({ cls: "attest-research-plan-branch__number", text: String(number) });
    button.createSpan({
      cls: "attest-research-plan-map__node-title",
      text: branch.title,
      attr: { dir: "auto" },
    });
    if (status) renderMapNodeStatus(button, status);
    controls.set(branch.branchId, button);
  };
  for (const { level, x } of layout.columns) {
    renderHeading(canvas, x, t("chat.deepResearch.stage.title", { number: level + 1 }));
    for (const box of layout.nodes.filter((node) => node.x === x)) renderBranchNode(box);
    const gate = layout.gates.find((gate) => gate.level === level);
    if (gate) {
      const label = t("chat.deepResearch.checkpoint.label", { number: level + 1 });
      const diamond = canvas.createEl("button", {
        cls: "attest-research-plan-map__checkpoint",
        attr: { type: "button", "aria-label": label, "aria-controls": id, title: label },
      });
      diamond.setCssProps({ "--attest-plan-map-node-x": `${gate.x}px` });
      setIcon(diamond.createSpan({ attr: { "aria-hidden": "true" } }), "diamond");
      diamond.addEventListener("click", () => actions.selectMarker(level));
      controls.set(level, diamond);
    }
  }
  renderHeading(canvas, layout.finals[0].x, t("chat.deepResearch.schema.final"));
  const renderFinalNode = (box: FinalNode & MapNodeBox): void => {
    const button = renderNode(canvas, box, id, () => actions.selectMarker(box.id));
    button.addClass("attest-research-plan-map__node--final");
    const title = finalTitle(box, t);
    const status = presentation.finalStatus?.(box.stage, box.round);
    button.setAttribute("aria-label", status ? `${title} · ${status.label}` : title);
    setIcon(button.createSpan({ attr: { "aria-hidden": "true" } }), PLAN_FINAL_ICONS[box.stage]);
    button.createSpan({ text: title });
    if (status) renderMapNodeStatus(button, status);
    const subtitle = status ? "" : planFinalSubtitle(box.stage, plan.reportOutline.length, flow, t);
    if (subtitle) {
      const subtitleId = `${id}-${box.stage}-subtitle`;
      button.setAttribute("aria-describedby", subtitleId);
      button.createSpan({
        cls: "attest-research-plan-map__final-subtitle",
        text: subtitle,
        attr: { id: subtitleId },
      });
    }
    controls.set(box.id, button);
  };
  const tail = [
    ...layout.finals.map((box) => ({ order: box.order, render: () => renderFinalNode(box) })),
    ...layout.fixColumns.map(({ x, order }) => ({
      order,
      render() {
        renderHeading(canvas, x, t("chat.deepResearch.review.added"));
        for (const box of layout.nodes.filter((node) => node.x === x)) renderBranchNode(box);
      },
    })),
  ].sort((left, right) => left.order - right.order);
  for (const { render } of tail) render();

  scroll.scrollLeft = state.schemaScrollLeft;
  presentation.renderWarning?.(section);
  const details = section.createDiv({
    cls: "attest-research-plan-map__details",
    attr: { role: "region", id },
  });
  const selection = () => state.selected ?? state.marker;
  const close = () => {
    const chosen = selection();
    actions.clear();
    if (chosen !== null) controls.get(chosen)?.focus();
  };
  section.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || details.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });

  const refresh = () => {
    const chosen = selection();
    const related = refreshEdges(typeof chosen === "string" ? chosen : undefined);
    for (const [id, button] of controls) {
      button.setAttribute("aria-expanded", String(id === chosen));
      button.toggleClass(
        "attest-research-plan-map__node--related",
        typeof id === "string" && related.has(id),
      );
    }
    presentation.renderDetails(details, close);
  };
  refresh();
  return refresh;
}

function planFinalSubtitle(
  stage: PlanFinalStage,
  sections: number,
  flow: Pick<PlanFlow, "hypothesisCycles">,
  t: Translate,
): string {
  if (stage === "hypotheses") {
    return t("chat.deepResearch.final.hypothesesCycles", { cycles: flow.hypothesisCycles! });
  }
  if (stage === "review" || sections === 0) return "";
  return t("chat.deepResearch.final.sectionCount", { count: sections });
}

function renderMapNodeStatus(button: HTMLElement, status: PlanMapStatus): void {
  button.toggleClass("attest-research-plan-map__node--incomplete", !status.complete);
  if (status.tone) button.addClass(`attest-research-plan-map__node--${status.tone}`);
  setIcon(
    button.createSpan({
      cls: "attest-research-plan-map__node-status",
      attr: { "aria-hidden": "true" },
    }),
    status.icon,
  );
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

function renderNode(
  canvas: HTMLElement,
  { x, y, width, height }: MapNodeBox,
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
  { width, height, edges, gates }: ReturnType<typeof layoutPlanMap>,
  direction: "ltr" | "rtl",
): (selection: string | undefined) => ReadonlySet<string> {
  const doc = canvas.ownerDocument;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "attest-research-plan-map__drawing");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("aria-hidden", "true");
  for (const { x, top, bottom } of gates) {
    const gate = doc.createElementNS(SVG_NS, "path");
    gate.setAttribute("class", "attest-research-plan-map__gate");
    gate.setAttribute("d", `M ${x} ${top} V ${bottom}`);
    svg.appendChild(gate);
  }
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
    const related = new Set<string>();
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
