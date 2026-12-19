import { Setting } from "obsidian";

import type { Translate } from "@adapters/i18n";
import { checkExportFolder } from "@core/research/deepResearch";
import { LanguageSettingsSection } from "./LanguageSettingsSection";
import type { LanguageSettingsSectionOptions } from "./LanguageSettingsSection";
import { renderCategoryHeading } from "./shared";

export interface GeneralSettingsSectionOptions {
  t: Translate;
  language?: LanguageSettingsSectionOptions;
  setup?: { onRun: () => void };
  isDebugMode(): boolean;
  setDebugMode(value: boolean): void;
  getResearchExportFolder(): string;
  setResearchExportFolder(value: string): void;
  saveSettings(): Promise<void>;
  refreshChatViews(): void;
}

/**
 * Renders the General block of plain rows: interface language, research export folder, debug
 * mode, and the setup wizard entry. Changing Debug mode persists the setting and redisplays open
 * chat views so debug-only cells appear or disappear without reopening the view.
 */
export class GeneralSettingsSection {
  constructor(private readonly options: GeneralSettingsSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    renderCategoryHeading(containerEl, t("settings.general.heading"));
    if (this.options.language)
      new LanguageSettingsSection(this.options.language).render(containerEl);
    this.renderExportFolder(containerEl);
    this.renderDebugMode(containerEl);
    this.renderSetup(containerEl);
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

  private renderDebugMode(containerEl: HTMLElement): void {
    const { t } = this.options;
    new Setting(containerEl)
      .setName(t("settings.advanced.debugMode.name"))
      .setDesc(t("settings.advanced.debugMode.desc"))
      .addToggle((toggle) =>
        toggle.setValue(this.options.isDebugMode()).onChange(async (value) => {
          this.options.setDebugMode(value);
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
