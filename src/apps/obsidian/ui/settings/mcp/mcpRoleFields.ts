import { Setting, type ToggleComponent } from "obsidian";

import {
  MCP_SERVER_ROLES,
  MCP_USAGE_CHARS,
  mcpEmbedsByDefault,
  mcpRoleIsSource,
  type McpServerRole,
} from "@core/mcp";
import type { MessageKey, Translate } from "@adapters/i18n";
import type { McpProfileDraft } from "./mcpProfileDraft";

const ROLE_KEYS = {
  "web-search": {
    label: "mcp.serverModal.role.webSearch",
    desc: "mcp.serverModal.role.webSearch.desc",
  },
  database: {
    label: "mcp.serverModal.role.database",
    desc: "mcp.serverModal.role.database.desc",
  },
  actions: {
    label: "mcp.serverModal.role.actions",
    desc: "mcp.serverModal.role.actions.desc",
  },
} satisfies Record<McpServerRole, { label: MessageKey; desc: MessageKey }>;

/** Returns the message key of the short name of a server role. */
export function mcpRoleLabelKey(role: McpServerRole): MessageKey {
  return ROLE_KEYS[role].label;
}

/** Renders the role choice with a description of the chosen role, the consent to embed results and the usage text field. */
export function renderMcpRoleFields(
  containerEl: HTMLElement,
  options: { t: Translate; draft: McpProfileDraft; readOnly: boolean },
): void {
  const { t, draft, readOnly } = options;
  const roleSetting = new Setting(containerEl)
    .setName(t("mcp.serverModal.role.name"))
    .setDesc(t(ROLE_KEYS[draft.role].desc));
  roleSetting.addDropdown((dropdown) => {
    for (const role of MCP_SERVER_ROLES) dropdown.addOption(role, t(ROLE_KEYS[role].label));
    dropdown
      .setValue(draft.role)
      .setDisabled(readOnly)
      .onChange((value) => {
        draft.role = value as McpServerRole;
        draft.embedResults = mcpEmbedsByDefault(draft.role);
        roleSetting.setDesc(t(ROLE_KEYS[draft.role].desc));
        embed.settingEl.hidden = !mcpRoleIsSource(draft.role);
        embedToggle.setValue(draft.embedResults);
      });
  });
  let embedToggle!: ToggleComponent;
  const embed = new Setting(containerEl)
    .setName(t("mcp.serverModal.embed.name"))
    .setDesc(t("mcp.serverModal.embed.desc"))
    .addToggle((toggle) => {
      embedToggle = toggle
        .setValue(draft.embedResults)
        .setDisabled(readOnly)
        .onChange((value) => {
          draft.embedResults = value;
        });
      toggle.toggleEl.setAttribute("aria-label", t("mcp.serverModal.embed.name"));
    });
  embed.settingEl.hidden = !mcpRoleIsSource(draft.role);
  const usageSetting = new Setting(containerEl)
    .setName(t("mcp.serverModal.usage.name"))
    .setDesc(t("mcp.serverModal.usage.desc"));
  const usage = usageSetting.controlEl.createEl("textarea", {
    cls: "attest-mcp-modal__usage",
    attr: {
      rows: "4",
      dir: "auto",
      maxlength: String(MCP_USAGE_CHARS),
      "aria-label": t("mcp.serverModal.usage.name"),
    },
  });
  usage.value = draft.usage;
  usage.disabled = readOnly;
  usage.addEventListener("input", () => {
    draft.usage = usage.value;
  });
}
