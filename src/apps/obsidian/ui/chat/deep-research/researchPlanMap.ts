import type { Translate } from "@adapters/i18n";
import type { ResearchPlan } from "@core/research/deepResearch";
import { layoutPlanMap } from "./researchPlanMapLayout";
import { observePlanResize, reservePlanMapScrollbarGutter } from "./researchPlanObservers";
import type { PlanViewState } from "./researchPlanViewState";

const SVG_NS = "http://www.w3.org/2000/svg";
const MAP_OPEN_WIDTH = 560;
let nextMapId = 0;

/** Renders the collapsible map and returns a function to reflect the shared selection. */
export function renderPlanMap(
  viewEl: HTMLElement,
  cardEl: HTMLElement,
  plan: ResearchPlan,
  state: PlanViewState,
  t: Translate,
  onSelect: (branchId: string) => void,
): () => void {
  const section = viewEl.createDiv({ cls: "attest-research-plan-map" });
  reservePlanMapScrollbarGutter(section);
  const id = `attest-plan-map-${++nextMapId}`;
  const toggle = section.createEl("button", {
    cls: "attest-research-plan-map__toggle",
    attr: { type: "button", "aria-controls": id },
  });
  toggle.createSpan({
    cls: "attest-research-plan__omissions-chevron",
    attr: { "aria-hidden": "true" },
  });
  toggle.createSpan({ text: t("chat.deepResearch.stage.map") });
  const scroll = section.createDiv({ cls: "attest-research-plan-map__scroll", attr: { id } });
  const win = viewEl.ownerDocument.defaultView;
  const direction = win?.getComputedStyle(viewEl).direction === "rtl" ? "rtl" : "ltr";
  const layout = layoutPlanMap(plan, direction);
  const canvas = scroll.createDiv({ cls: "attest-research-plan-map__canvas" });
  canvas.setCssProps({
    "--attest-plan-map-width": `${layout.width}px`,
    "--attest-plan-map-height": `${layout.height}px`,
  });
  const refreshEdges = renderEdges(canvas, layout);
  const nodes = layout.nodes.map(({ branch, number, x, y, width, height }) => {
    const { branchId, title, enabled } = branch;
    const disabled = enabled ? "" : ` · ${t("chat.deepResearch.stage.disabled")}`;
    const button = canvas.createEl("button", {
      cls: "attest-research-plan-map__node",
      attr: { type: "button", title, "aria-label": `${number} ${title}${disabled}` },
    });
    button.toggleClass("attest-research-plan-map__node--disabled", !enabled);
    button.setCssProps({
      "--attest-plan-map-node-x": `${x}px`,
      "--attest-plan-map-node-y": `${y}px`,
      "--attest-plan-map-node-width": `${width}px`,
      "--attest-plan-map-node-height": `${height}px`,
    });
    button.createSpan({ cls: "attest-research-plan-branch__number", text: String(number) });
    button.createSpan({
      cls: "attest-research-plan-map__node-title",
      text: title,
      attr: { dir: "auto" },
    });
    button.addEventListener("click", () => onSelect(branchId));
    return { button, branchId };
  });
  const refreshSelection = (): void => {
    for (const { button, branchId } of nodes) {
      button.setAttribute("aria-pressed", String(branchId === state.selected));
    }
    refreshEdges(state.selected);
  };
  refreshSelection();

  const refreshOpen = (): void => {
    const open = state.mapOpen ?? cardEl.getBoundingClientRect().width >= MAP_OPEN_WIDTH;
    if (!open && scroll.contains(viewEl.ownerDocument.activeElement)) {
      toggle.focus({ preventScroll: true });
    }
    scroll.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => {
    state.mapOpen = scroll.hidden === true;
    refreshOpen();
  });
  refreshOpen();
  observePlanResize(section, [cardEl], refreshOpen, { box: "border-box" });

  return refreshSelection;
}

function renderEdges(
  canvas: HTMLElement,
  { width, height, edges }: ReturnType<typeof layoutPlanMap>,
): (selection: string | null) => void {
  const document = canvas.ownerDocument;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "attest-research-plan-map__drawing");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("aria-hidden", "true");
  const normal = document.createElementNS(SVG_NS, "g");
  const active = document.createElementNS(SVG_NS, "g");
  svg.append(normal, active);
  canvas.appendChild(svg);
  const paths = edges.map(({ from, to, kind, path }) => {
    const element = document.createElementNS(SVG_NS, "path");
    element.setAttribute(
      "class",
      `attest-research-plan-map__edge attest-research-plan-map__edge--${kind}`,
    );
    element.setAttribute("d", path);
    normal.appendChild(element);
    return { from, to, element };
  });
  return (selection) => {
    for (const { from, to, element } of paths) {
      const selected = selection === from || selection === to;
      element.classList.toggle("attest-research-plan-map__edge--selected", selected);
      const group = selected ? active : normal;
      if (element.parentNode !== group) group.appendChild(element);
    }
  };
}
