import { Setting } from "obsidian";

import type { Translate } from "@adapters/i18n";
import { checkExportFolder } from "@core/research/deepResearch";
import { renderCollapsibleGroup } from "./collapsibleGroup";
import { LanguageSettingsSection } from "./LanguageSettingsSection";
import type { LanguageSettingsSectionOptions } from "./LanguageSettingsSection";
import { renderCategoryHeading } from "./shared";

export interface GroupOpenState {
  isOpen(id: string, fallback: boolean): boolean;
  setOpen(id: string, open: boolean): void;
}

export interface GeneralSettingsSectionOptions {
  t: Translate;
  language?: LanguageSettingsSectionOptions;
  setup?: { onRun: () => void };
  deleteAllChats(): void;
  isDebugMode(): boolean;
  setDebugMode(value: boolean): void;
  getResearchExportFolder(): string;
  setResearchExportFolder(value: string): void;
  saveSettings(): Promise<void>;
  refreshChatViews(): void;
  groupState?: GroupOpenState;
}

/**
 * Renders the General block: interface language and the setup wizard entry as plain rows, and a
 * collapsed Advanced group holding the research export folder, debug mode and the delete-all-chats
 * button. Changing Debug mode
 * persists the setting and redisplays open chat views so debug-only cells appear or disappear.
 */
export class GeneralSettingsSection {
  constructor(private readonly options: GeneralSettingsSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    renderCategoryHeading(containerEl, t("settings.general.heading"));
    if (this.options.language)
      new LanguageSettingsSection(this.options.language).render(containerEl);
    this.renderSetup(containerEl);
    const { groupState } = this.options;
    const advanced = renderCollapsibleGroup(containerEl, {
      id: "advanced",
      title: t("common.advanced"),
      summary: () => (this.options.isDebugMode() ? t("settings.advanced.debugMode.name") : ""),
      open: groupState?.isOpen("advanced", false) ?? false,
      onToggle: (open) => groupState?.setOpen("advanced", open),
    });
    this.renderExportFolder(advanced.contentEl);
    this.renderDebugMode(advanced.contentEl, () => advanced.refreshSummary());
    this.renderDeleteChats(advanced.contentEl);
  }

  private renderDeleteChats(containerEl: HTMLElement): void {
    const { t } = this.options;
    new Setting(containerEl)
      .setName(t("settings.advanced.deleteChats.name"))
      .setDesc(t("settings.advanced.deleteChats.desc"))
      .addButton((button) => {
        button.buttonEl.addClass("mod-warning");
        button
          .setButtonText(t("settings.advanced.deleteChats.action"))
          .onClick(() => this.options.deleteAllChats());
      });
  }

  private renderExportFolder(containerEl: HTMLElement): void {
    const { t } = this.options;
    const folderSetting = new Setting(containerEl)
      .setName(t("settings.advanced.researchExportFolder.name"))
      .setDesc(t("settings.advanced.researchExportFolder.desc"));
    const errorEl = folderSetting.descEl.createDiv({ cls: "attest-settings-error" });
    folderSetting.addText((text) =>
      text.setValue(this.options.getResearchExportFolder()).onChange(async (value) => {
        const checked = checkExportFolder(value);
        errorEl.setText(checked.ok ? "" : checked.reason);
        if (!checked.ok) return;
        this.options.setResearchExportFolder(checked.folder);
        await this.options.saveSettings();
      }),
    );
  }

  private renderDebugMode(containerEl: HTMLElement, onChanged: () => void): void {
    const { t } = this.options;
    new Setting(containerEl)
      .setName(t("settings.advanced.debugMode.name"))
      .setDesc(t("settings.advanced.debugMode.desc"))
      .addToggle((toggle) =>
        toggle.setValue(this.options.isDebugMode()).onChange(async (value) => {
          this.options.setDebugMode(value);
          onChanged();
          await this.options.saveSettings();
          this.options.refreshChatViews();
        }),
      );
  }

  private renderSetup(containerEl: HTMLElement): void {
    const { t, setup } = this.options;
    if (!setup) return;
    new Setting(containerEl)
      .setName(t("settings.tab.setup.name"))
      .setDesc(t("settings.tab.setup.rerunDesc"))
      .addButton((button) =>
        button.setButtonText(t("settings.tab.setup.rerunAction")).onClick(() => setup.onRun()),
      );
  }
}
