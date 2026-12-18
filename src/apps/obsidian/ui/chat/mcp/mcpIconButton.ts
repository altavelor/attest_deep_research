import { setIcon } from "obsidian";

export interface McpIconButtonOptions {
  cls: string;
  icon: string;
  label: string;
  disabled: boolean;
  onClick(): void;
}

/** Renders an icon-only button of the MCP window; its text is only the title and the accessible name. */
export function renderMcpIconButton(
  parentEl: HTMLElement,
  options: McpIconButtonOptions,
): HTMLButtonElement {
  const buttonEl = parentEl.createEl("button", {
    cls: `attest-mcp-chat__icon-button ${options.cls}`,
    attr: { type: "button", title: options.label, "aria-label": options.label },
  });
  setIcon(buttonEl, options.icon);
  buttonEl.disabled = options.disabled;
  buttonEl.addEventListener("click", () => options.onClick());
  return buttonEl;
}
