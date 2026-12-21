import { setIcon } from "obsidian";

export interface CollapsibleGroupOptions {
  id: string;
  title: string;
  summary: () => string;
  open: boolean;
  onToggle?: (open: boolean) => void;
}

export interface CollapsibleGroup {
  contentEl: HTMLElement;
  setOpen(open: boolean): void;
  refreshSummary(): void;
}

let groupCounter = 0;

/** Draws a settings group header button with a chevron and, while closed, a one-line summary above a collapsible content element. */
export function renderCollapsibleGroup(
  host: HTMLElement,
  options: CollapsibleGroupOptions,
): CollapsibleGroup {
  const contentId = `attest-group-${options.id}-${++groupCounter}`;
  const header = host.createDiv({ cls: "attest-setting-group-header" });
  const button = header.createEl("button", {
    cls: "attest-setting-group-header__toggle",
    attr: { type: "button", "aria-controls": contentId },
  });
  const chevron = button.createSpan({ attr: { "aria-hidden": "true" } });
  button.createSpan({ text: options.title });
  const summaryEl = button.createSpan({ cls: "attest-setting-group-header__summary" });
  const contentEl = host.createDiv({ attr: { id: contentId } });
  let open = options.open;

  const refreshSummary = (): void => {
    summaryEl.setText(open ? "" : options.summary());
  };
  const apply = (): void => {
    button.setAttribute("aria-expanded", String(open));
    contentEl.hidden = !open;
    chevron.empty();
    setIcon(chevron, open ? "chevron-down" : "chevron-right");
    refreshSummary();
  };
  apply();

  button.addEventListener("click", () => {
    open = !open;
    apply();
    options.onToggle?.(open);
  });

  return {
    contentEl,
    setOpen(next: boolean) {
      open = next;
      apply();
    },
    refreshSummary,
  };
}
