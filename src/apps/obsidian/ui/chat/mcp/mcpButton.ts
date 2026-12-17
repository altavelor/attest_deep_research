import { setIcon } from "obsidian";

import {
  mcpAvailableInMode,
  mcpTransportAvailable,
  type ChatMcpServer,
  type McpLaunchCheck,
} from "@core/mcp";
import type { ResearchMode } from "@core/research";
import type { Translate } from "@adapters/i18n";

export interface McpButtonState {
  enabledCount: number;
  errorCount: number;
  modelToolless: boolean;
}

export interface McpButton {
  buttonEl: HTMLButtonElement;
  update(state: McpButtonState): void;
}

/**
 * Decides whether the composer shows the MCP button and with what counts. Without
 * servers or in Instant mode there is no button; an enabled server counts as failing when
 * its last check failed, its catalog is stale, its transport cannot run here or its local
 * command is not confirmed on this device.
 */
export function mcpButtonState(input: {
  servers: ChatMcpServer[];
  mode: ResearchMode;
  desktop: boolean;
  modelToolless: boolean;
  launchAllowed?: McpLaunchCheck;
}): McpButtonState | null {
  if (input.servers.length === 0 || !mcpAvailableInMode(input.mode)) return null;
  const enabled = input.servers.filter((server) => server.enabled);
  const errorCount = enabled.filter(
    (server) =>
      server.profile.lastCheckError !== undefined ||
      server.profile.catalogStale === true ||
      !mcpTransportAvailable(server.profile.transport.kind, input.desktop) ||
      (server.profile.transport.kind === "stdio" &&
        input.launchAllowed?.(server.profile) === false),
  ).length;
  return { enabledCount: enabled.length, errorCount, modelToolless: input.modelToolless };
}

/** Creates the detached composer pill that opens the chat's MCP servers; it shares the agents button look. */
export function createMcpButton(doc: Document, t: Translate, onOpen: () => void): McpButton {
  const buttonEl = doc.createElement("button");
  buttonEl.className = "attest-chat__agents-button attest-chat__mcp-button";
  buttonEl.type = "button";
  const contentEl = buttonEl.createSpan({ cls: "attest-chat__agents-button-content" });
  setIcon(contentEl.createSpan({ cls: "attest-chat__agents-button-icon" }), "plug");
  const countEl = contentEl.createSpan({
    cls: "attest-chat__agents-button-count",
    attr: { "aria-live": "polite" },
  });
  const errorEl = contentEl.createSpan({ cls: "attest-chat__mcp-button-error", text: "!" });
  buttonEl.addEventListener("click", () => onOpen());

  const update = (state: McpButtonState): void => {
    const count = String(state.enabledCount);
    if (countEl.textContent !== count) countEl.setText(count);
    const failing = state.errorCount > 0;
    errorEl.toggleClass("is-hidden", !failing);
    buttonEl.toggleClass("is-active", state.enabledCount > 0);
    buttonEl.toggleClass("has-error", failing);
    buttonEl.toggleClass("is-warning", state.modelToolless);
    const label = failing
      ? t("mcp.button.ariaErrors", { count, errors: String(state.errorCount) })
      : state.modelToolless
        ? t("mcp.button.ariaToolless")
        : t("mcp.button.aria", { count });
    buttonEl.setAttr("aria-label", label);
    buttonEl.setAttr("title", t("mcp.button.tooltip", { count }));
  };
  return { buttonEl, update };
}
