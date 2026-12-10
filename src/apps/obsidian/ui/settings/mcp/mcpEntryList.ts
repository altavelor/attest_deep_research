import type { McpNameValue } from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { createIconButton } from "../shared";

export interface McpEntryListOptions {
  t: Translate;
  entries: McpNameValue[];
  readOnly: boolean;
  onRemove(index: number): void;
}

/**
 * Renders editable name, value and secret rows that write straight into the
 * given entries. A secret value is shown as a password field.
 */
export function renderMcpEntryList(containerEl: HTMLElement, options: McpEntryListOptions): void {
  const { t, readOnly } = options;
  const list = containerEl.createDiv({ cls: "attest-mcp-modal__entries" });
  options.entries.forEach((entry, index) => {
    const row = list.createDiv({ cls: "attest-mcp-modal__entry" });
    const nameInput = row.createEl("input", {
      cls: "attest-mcp-modal__entry-name",
      attr: { type: "text", placeholder: t("mcp.serverModal.entry.namePlaceholder") },
    });
    nameInput.value = entry.name;
    nameInput.disabled = readOnly;
    nameInput.addEventListener("input", () => {
      entry.name = nameInput.value;
    });
    const valueInput = row.createEl("input", {
      cls: "attest-mcp-modal__entry-value",
      attr: {
        type: entry.secret ? "password" : "text",
        placeholder: t("mcp.serverModal.entry.valuePlaceholder"),
      },
    });
    valueInput.value = entry.value;
    valueInput.disabled = readOnly;
    valueInput.addEventListener("input", () => {
      entry.value = valueInput.value;
    });
    const secretLabel = row.createEl("label", { cls: "attest-mcp-modal__entry-secret" });
    const secretInput = secretLabel.createEl("input", { attr: { type: "checkbox" } });
    secretInput.checked = entry.secret;
    secretInput.disabled = readOnly;
    secretLabel.createSpan({ text: t("mcp.serverModal.entry.secret") });
    secretInput.addEventListener("change", () => {
      entry.secret = secretInput.checked;
      valueInput.type = entry.secret ? "password" : "text";
    });
    if (!readOnly) {
      createIconButton(row, {
        icon: "x",
        label: t("mcp.serverModal.entry.remove"),
        onClick: () => options.onRemove(index),
      });
    }
  });
}
