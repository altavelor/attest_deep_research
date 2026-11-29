import type { Translate } from "@adapters/i18n";

export interface ChatSetupRequiredOptions {
  t: Translate;
  onOpenSetup: () => void;
}

/**
 * Renders the centred prompt that replaces the transcript while no chat model
 * profile exists. Its button is the only way forward, so it opens the setup wizard.
 */
export function renderChatSetupRequired(
  containerEl: HTMLElement,
  options: ChatSetupRequiredOptions,
): void {
  const setup = containerEl.createDiv({ cls: "attest-chat__setup" });
  setup.createEl("p", {
    cls: "attest-chat__setup-text",
    text: options.t("chat.setup.description"),
  });
  const button = setup.createEl("button", {
    cls: "mod-cta attest-chat__setup-button",
    text: options.t("chat.setup.open"),
    attr: { type: "button" },
  });
  button.addEventListener("click", options.onOpenSetup);
}
