import { AttestSettings } from "@adapters/settings";
import { WebSourceHealthTracker } from "@application/web";
import { App, Setting, setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { WebIndexSettingsSection } from "./WebIndexSettingsSection";
import { WebSourcesSection } from "./WebSourcesSection";
import { renderCollapsibleGroup } from "./collapsibleGroup";
import { retrievalGroupSummary } from "./retrievalSummary";
import { renderCategoryHeading } from "./shared";

export interface RetrievalGroupState {
  isOpen(id: string, fallback: boolean): boolean;
  setOpen(id: string, open: boolean): void;
}

export interface RetrievalSettingsSectionOptions {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  settings: AttestSettings;
  webSourceHealth: WebSourceHealthTracker;
  hasActiveChatModel: boolean;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;
  webIndexUsedBytes?: () => Promise<number>;
  groupState?: RetrievalGroupState;
}

/** Renders all retrieval, graph-context, and web-source settings. */
export class RetrievalSettingsSection {
  private readonly groupState: RetrievalGroupState;

  constructor(private readonly options: RetrievalSettingsSectionOptions) {
    this.groupState = options.groupState ?? createMemoryGroupState();
  }

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    const contentEl = this.gateHost(containerEl);
    renderCategoryHeading(contentEl, t("settings.retrieval.heading"), t("settings.retrieval.desc"));
    this.renderGraphContext(this.renderGroup(contentEl, "graph", false).contentEl);
    this.renderSearchAndCalculations(this.renderGroup(contentEl, "searchCalc", false).contentEl);
    this.renderWeb(this.renderGroup(contentEl, "web", true).contentEl);
  }

  private renderGroup(containerEl: HTMLElement, id: "graph" | "searchCalc" | "web", open: boolean) {
    const { t, settings } = this.options;
    const title = {
      graph: t("settings.retrieval.graph.heading"),
      searchCalc: t("settings.retrieval.group.searchCalc.heading"),
      web: t("settings.retrieval.web.heading"),
    }[id];
    return renderCollapsibleGroup(containerEl, {
      id,
      title,
      summary: () => (id === "web" ? "" : retrievalGroupSummary(t, settings, id)),
      open: this.groupState.isOpen(id, open),
      onToggle: (next) => this.groupState.setOpen(id, next),
    });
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
    new WebSourcesSection({
      app: this.options.app,
      t: this.options.t,
      getDirection: this.options.getDirection,
      getSettings: () => this.options.settings,
      saveSettings: () => this.options.saveSettings(),
      requestRedisplay: () => this.options.requestRedisplay(),
      getSourceIssue: (sourceId) => this.options.webSourceHealth.getIssue(sourceId),
      resetSourceIssue: (sourceId) => this.options.webSourceHealth.reset(sourceId),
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

function createMemoryGroupState(): RetrievalGroupState {
  const state = new Map<string, boolean>();
  return {
    isOpen: (id, fallback) => state.get(id) ?? fallback,
    setOpen: (id, open) => void state.set(id, open),
  };
}
