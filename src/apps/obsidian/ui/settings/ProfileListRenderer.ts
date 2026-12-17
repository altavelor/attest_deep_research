import type { McpServerRole } from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { mcpRoleLabelKey } from "./mcp/mcpRoleFields";
import { createIconButton, ProfileStatus } from "./shared";

export type ProfileListTag = "Agent" | "Tools" | "Instant" | "HTTP" | "stdio" | McpServerRole;

export interface ProfileListItemOptions {
  t: Translate;
  name: string;
  tags?: ProfileListTag[];
  status: ProfileStatus | null;
  toggle?: {
    value: boolean;
    label: string;
    onChange(value: boolean): void | Promise<void>;
  };
  canDelete: boolean;
  deleteTooltip: string;
  extraActions?: Array<{
    icon: string;
    className?: string;
    label: string;
    hidden?: boolean;
    disabled?: boolean;
    onClick(): void | Promise<void>;
  }>;
  onEdit(): void;
  onDelete(): void | Promise<void>;
}

export function renderProfileList(
  t: Translate,
  containerEl: HTMLElement,
  title: string,
  onAdd: () => void,
  stateColumn?: string,
): HTMLElement {
  const section = containerEl.createDiv({ cls: "attest-settings-profile-section" });
  const header = section.createDiv({ cls: "attest-settings-profile-section__header" });
  header.createEl("h3", { text: title });
  createIconButton(header, {
    icon: "plus",
    label: t("settings.profileList.addAction", { title: title.toLowerCase() }),
    onClick: onAdd,
  });

  const table = section.createDiv({
    cls: `attest-settings-profile-table${stateColumn ? " attest-settings-profile-table--state" : ""}`,
  });
  const tableHeader = table.createDiv({
    cls: "attest-settings-profile-table__header",
    attr: { role: "row" },
  });
  tableHeader.createSpan({ text: t("settings.profileList.column.profile") });
  tableHeader.createSpan({ text: t("settings.profileList.column.status") });
  tableHeader.createSpan({ text: t("settings.profileList.column.actions") });
  if (stateColumn) tableHeader.createSpan({ text: stateColumn });
  return table.createDiv({ cls: "attest-settings-profile-list" });
}

export function renderProfileListItem(
  containerEl: HTMLElement,
  options: ProfileListItemOptions,
): void {
  const { t } = options;
  const row = containerEl.createDiv({ cls: "attest-settings-profile-list__item" });
  row.createDiv({ cls: "attest-settings-profile-list__name", text: options.name });
  const statusCell = row.createDiv({ cls: "attest-settings-profile-list__status-cell" });
  if (options.status) {
    statusCell.createSpan({
      cls: `attest-settings-profile-list__status ${options.status.kind}`,
      text: options.status.label,
      attr: { title: options.status.title },
    });
  }
  for (const tag of options.tags ?? []) {
    statusCell.createSpan({
      cls: `attest-settings-profile-list__status attest-settings-profile-list__tag--${tag.toLowerCase()}`,
      text: profileListTagLabel(t, tag),
    });
  }
  const actions = row.createDiv({ cls: "attest-settings-profile-list__actions" });
  const defaultAction = options.extraActions?.[0];
  const defaultSlot = actions.createSpan({ cls: "attest-settings-profile-list__action-slot" });
  if (defaultAction && !defaultAction.hidden) {
    createIconButton(defaultSlot, {
      icon: defaultAction.icon,
      className: defaultAction.className,
      label: defaultAction.label,
      disabled: defaultAction.disabled,
      onClick: () => void defaultAction.onClick(),
    });
  }
  for (const action of options.extraActions ?? []) {
    if (action === defaultAction || action.hidden) continue;
    createIconButton(actions.createSpan({ cls: "attest-settings-profile-list__action-slot" }), {
      icon: action.icon,
      className: action.className,
      label: action.label,
      disabled: action.disabled,
      onClick: () => void action.onClick(),
    });
  }
  createIconButton(actions.createSpan({ cls: "attest-settings-profile-list__action-slot" }), {
    icon: "pencil",
    label: t("settings.profileList.editAction"),
    onClick: () => options.onEdit(),
  });
  createIconButton(actions.createSpan({ cls: "attest-settings-profile-list__action-slot" }), {
    icon: "trash",
    label: options.deleteTooltip,
    disabled: !options.canDelete,
    onClick: () => void options.onDelete(),
  });
  const { toggle } = options;
  if (!toggle) return;
  const lamp = row.createDiv({ cls: "attest-settings-websource-list__state" }).createEl("button", {
    cls: `attest-settings-websource-lamp is-${toggle.value ? "on" : "off"}`,
    attr: { type: "button", "aria-label": toggle.label, title: toggle.label },
  });
  lamp.addEventListener("click", () => void toggle.onChange(!toggle.value));
}

function profileListTagLabel(t: Translate, tag: ProfileListTag): string {
  switch (tag) {
    case "Agent":
      return t("settings.profileList.tag.agent");
    case "Tools":
      return t("settings.profileList.tag.tools");
    case "HTTP":
      return t("mcp.settings.tag.http");
    case "stdio":
      return t("mcp.settings.tag.stdio");
    case "web-search":
    case "database":
    case "actions":
      return t(mcpRoleLabelKey(tag));
    default:
      return t("settings.profileList.tag.instant");
  }
}
