import { Menu, Setting, setIcon, type ExtraButtonComponent } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type { RowStatus } from "./rowStatus";

export interface RowMenuItem {
  title: string;
  icon?: string;
  disabled?: boolean;
  disabledReason?: string;
  destructive?: boolean;
  onClick: () => void | Promise<void>;
}

export interface SettingRowOptions {
  t: Translate;
  id?: string;
  name: string;
  badge?: { label: string; title?: string };
  desc?: string;
  status?: RowStatus | null;
  control?: (setting: Setting) => void;
  menu?: RowMenuItem[];
  moreLabel?: string;
  onEdit?: () => void;
  editLabel?: string;
  editDisabled?: boolean;
}

export interface SettingRowParts {
  setting: Setting;
  rowEl: HTMLElement;
}

export function renderSettingRow(host: HTMLElement, options: SettingRowOptions): SettingRowParts {
  const {
    t,
    id,
    name,
    badge,
    desc,
    status,
    control,
    menu,
    moreLabel,
    onEdit,
    editLabel,
    editDisabled,
  } = options;
  const setting = new Setting(host).setName(name).setClass("attest-setting-row");
  const rowEl = setting.settingEl;

  if (id !== undefined) rowEl.dataset.attestRow = id;
  if (badge) {
    const badgeEl = setting.nameEl.createSpan({
      cls: "attest-setting-row__badge",
      text: badge.label,
    });
    if (badge.title !== undefined) badgeEl.title = badge.title;
  }

  if (desc !== undefined) {
    setting.setDesc(desc);
  } else if (status) {
    renderStatus(setting.descEl, status);
  }

  control?.(setting);
  if (menu?.length) {
    setting.addExtraButton((button) => {
      const anchor = button.extraSettingsEl;
      configureRowAction(button, "ellipsis", moreLabel ?? t("settings.row.more", { name }), () =>
        openRowMenu(anchor, menu),
      );
      anchor.setAttribute("aria-haspopup", "menu");
    });
  }
  if (onEdit) {
    setting.addExtraButton((button) =>
      configureRowAction(
        button,
        "chevron-right",
        editLabel ?? t("settings.row.edit", { name }),
        onEdit,
        editDisabled,
      ),
    );
  }

  return { setting, rowEl };
}

function configureRowAction(
  button: ExtraButtonComponent,
  icon: string,
  label: string,
  onClick: () => void,
  disabled = false,
): void {
  button.setIcon(icon).setTooltip(label).setDisabled(disabled);
  if (!disabled) button.onClick(onClick);
  const el = button.extraSettingsEl;
  el.tabIndex = disabled ? -1 : 0;
  el.setAttribute("role", "button");
  if (disabled) el.setAttribute("aria-disabled", "true");
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!disabled && !event.repeat) el.click();
  });
}

function renderStatus(host: HTMLElement, status: RowStatus): void {
  const line = host.createSpan({ cls: "attest-setting-row__status" });
  if (status.title !== undefined) line.title = status.title;
  const dot = line.createSpan({
    cls: `attest-status-dot is-${status.kind}`,
    attr: { "aria-hidden": "true" },
  });
  if (status.animated) dot.addClass("is-animated");
  line.createSpan({ text: status.text });
}

export function renderGroupHeader(
  host: HTMLElement,
  options: { title: string; action?: { label: string; disabled?: boolean; onClick: () => void } },
): HTMLElement {
  const { title, action } = options;
  const header = host.createDiv({ cls: "attest-setting-group-header" });
  header.createSpan({ text: title });
  if (action) {
    const button = header.createEl("button", { attr: { type: "button" } });
    setIcon(button.createSpan({ attr: { "aria-hidden": "true" } }), "plus");
    button.append(action.label);
    button.disabled = action.disabled ?? false;
    button.addEventListener("click", action.onClick);
  }
  return header;
}

export function openRowMenu(anchor: HTMLElement, items: RowMenuItem[]): void {
  const menu = new Menu().setUseNativeMenu(false);
  for (const item of items) {
    menu.addItem((entry) => {
      entry.setTitle(item.disabledReason ? `${item.title} — ${item.disabledReason}` : item.title);
      if (item.icon) entry.setIcon(item.icon);
      if (item.destructive) entry.setWarning(true);
      if (item.disabled) entry.setDisabled(true);
      else entry.onClick(() => item.onClick());
    });
  }
  const rect = anchor.getBoundingClientRect();
  menu.showAtPosition({ x: rect.left, y: rect.bottom }, anchor.ownerDocument);
}
