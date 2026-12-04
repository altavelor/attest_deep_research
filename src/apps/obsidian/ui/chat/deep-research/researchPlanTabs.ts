import type { Translate } from "@adapters/i18n";
import type { PlanViewState } from "./researchPlanViewState";

type PlanTab = PlanViewState["tab"];

const TABS = ["list", "schema"] as const;
let nextTabId = 0;

/** Creates a keyboard-operable pair of panels that share the plan's saved tab choice. */
export function renderPlanTabs(
  parent: HTMLElement,
  state: PlanViewState,
  t: Translate,
  note?: string,
) {
  const id = `attest-plan-tabs-${++nextTabId}`;
  const header = parent.createDiv({ cls: "attest-research-plan__tabs-header" });
  const bar = header.createDiv({
    cls: "attest-research-plan__tabs",
    attr: { role: "tablist", "aria-label": t("chat.deepResearch.card.title") },
  });
  const createButton = (tab: PlanTab) =>
    bar.createEl("button", {
      cls: "attest-research-plan__tab",
      text: t(`chat.deepResearch.schema.tab.${tab}`),
      attr: {
        type: "button",
        role: "tab",
        id: `${id}-${tab}`,
        "aria-controls": `${id}-panel-${tab}`,
      },
    });
  const buttons = { list: createButton("list"), schema: createButton("schema") };
  if (note) header.createSpan({ cls: "attest-research-finished__note", text: note });
  const createPanel = (tab: PlanTab) =>
    parent.createDiv({
      cls: "attest-research-plan__tabpanel",
      attr: {
        role: "tabpanel",
        id: `${id}-panel-${tab}`,
        "aria-labelledby": buttons[tab].id,
      },
    });
  const panels = { list: createPanel("list"), schema: createPanel("schema") };

  const show = (next: PlanTab) => {
    state.tab = next;
    for (const tab of TABS) {
      const active = tab === next;
      buttons[tab].setAttribute("aria-selected", String(active));
      buttons[tab].tabIndex = active ? 0 : -1;
      panels[tab].hidden = !active;
    }
  };

  for (const tab of TABS) {
    buttons[tab].addEventListener("click", () => show(tab));
    buttons[tab].addEventListener("keydown", (event) => {
      let next: PlanTab;
      switch (event.key) {
        case "Home":
          next = "list";
          break;
        case "End":
          next = "schema";
          break;
        case "ArrowLeft":
        case "ArrowRight":
          next = tab === "list" ? "schema" : "list";
          break;
        default:
          return;
      }
      event.preventDefault();
      show(next);
      buttons[next].focus();
    });
  }
  show(state.tab);
  return { ...panels, show };
}
