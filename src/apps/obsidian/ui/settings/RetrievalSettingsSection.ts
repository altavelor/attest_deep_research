import { AttestSettings } from "@adapters/settings";
import { App, Setting, setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { WebIndexSettingsSection } from "./WebIndexSettingsSection";
import { renderGroupHeader } from "./settingRow";
import { renderCategoryHeading } from "./shared";

export interface RetrievalSettingsSectionOptions {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  settings: AttestSettings;
  hasActiveChatModel: boolean;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;
  webIndexUsedBytes?: () => Promise<number>;
}

/** Renders all retrieval, graph-context, and web-search settings. */
export class RetrievalSettingsSection {
  constructor(private readonly options: RetrievalSettingsSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    const contentEl = this.gateHost(containerEl);
    renderCategoryHeading(contentEl, t("settings.retrieval.heading"), t("settings.retrieval.desc"));
    renderGroupHeader(contentEl, { title: t("settings.retrieval.graph.heading") });
    this.renderGraphContext(contentEl);
    renderGroupHeader(contentEl, { title: t("settings.retrieval.group.searchCalc.heading") });
    this.renderSearchAndCalculations(contentEl);
    renderGroupHeader(contentEl, { title: t("settings.retrieval.web.heading") });
    this.renderWeb(contentEl);
  }

  private gateHost(containerEl: HTMLElement): HTMLElement {
    if (this.options.hasActiveChatModel) return containerEl;

    const section = containerEl.createDiv({ cls: "attest-settings__gated-section" });
    const hint = section.createDiv({ cls: "attest-settings__gate-hint" });
    setIcon(hint.createSpan({ cls: "attest-settings__gate-hint-icon" }), "info");
    hint.createSpan({ text: this.options.t("settings.tab.gateHint") });
    return section.createDiv({
      cls: "attest-settings__gated-content is-disabled",
      attr: { "aria-disabled": "true", inert: "" },
    });
  }

  private renderGraphContext(containerEl: HTMLElement): void {
    const { t } = this.options;
    this.addToggle(
      containerEl,
      t("settings.retrieval.useLinkedNotes.name"),
      t("settings.retrieval.useLinkedNotes.desc"),
      "useLinkedNotes",
    );
    this.addToggle(
      containerEl,
      t("settings.retrieval.includeBacklinks.name"),
      t("settings.retrieval.includeBacklinks.desc"),
      "includeBacklinks",
    );
    this.addToggle(
      containerEl,
      t("settings.retrieval.expandFilteredContextThroughLinks.name"),
      t("settings.retrieval.expandFilteredContextThroughLinks.desc"),
      "expandFilteredContextThroughLinks",
    );
    new Setting(containerEl)
      .setName(t("settings.retrieval.graphDepth.name"))
      .setDesc(t("settings.retrieval.graphDepth.desc"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("1", "1")
          .addOption("2", "2")
          .setValue(String(this.options.settings.graphContextDepth))
          .onChange(async (value) => {
            this.options.settings.graphContextDepth = value === "2" ? 2 : 1;
            await this.options.saveSettings();
          }),
      );
  }

  private renderSearchAndCalculations(containerEl: HTMLElement): void {
    const { t } = this.options;
    this.addToggle(
      containerEl,
      t("settings.retrieval.expandSearchQuery.name"),
      t("settings.retrieval.expandSearchQuery.desc"),
      "expandSearchQuery",
    );
    this.addToggle(
      containerEl,
      t("settings.retrieval.scriptCalculations.name"),
      t("settings.retrieval.scriptCalculations.desc"),
      "scriptCalculations",
    );
  }

  private renderWeb(containerEl: HTMLElement): void {
    const { t } = this.options;
    this.addToggle(
      containerEl,
      t("settings.retrieval.useWebWhenFreshnessNeeded.name"),
      t("settings.retrieval.useWebWhenFreshnessNeeded.desc"),
      "useWebWhenFreshnessNeeded",
    );
    new WebIndexSettingsSection({
      t,
      settings: this.options.settings,
      saveSettings: () => this.options.saveSettings(),
      requestRedisplay: () => this.options.requestRedisplay(),
      usedBytes: this.options.webIndexUsedBytes,
    }).render(containerEl);
  }

  private addToggle(
    containerEl: HTMLElement,
    name: string,
    description: string,
    key:
      | "useLinkedNotes"
      | "includeBacklinks"
      | "expandFilteredContextThroughLinks"
      | "expandSearchQuery"
      | "scriptCalculations"
      | "useWebWhenFreshnessNeeded",
  ): void {
    new Setting(containerEl)
      .setName(name)
      .setDesc(description)
      .addToggle((toggle) =>
        toggle.setValue(this.options.settings[key]).onChange(async (value) => {
          this.options.settings[key] = value;
          await this.options.saveSettings();
        }),
      );
  }
}
