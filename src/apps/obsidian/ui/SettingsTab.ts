import { App, Notice, Platform, PluginSettingTab, Setting, setIcon } from "obsidian";
import type { SettingDefinitionItem, SettingGroup } from "obsidian";

import type AttestPlugin from "@apps/obsidian/main";
import { DiscoveredModel, normalizeSettingsState } from "@adapters/settings";
import { DataSourcesSection } from "./settings/DataSourcesSection";
import { DeleteAllChatsController } from "./settings/DeleteAllChatsController";
import { GeneralSettingsSection } from "./settings/GeneralSettingsSection";
import { SettingsCapabilityProber } from "./settings/SettingsCapabilityProber";
import { IndexProfilesSection } from "./settings/IndexProfilesSection";
import { ModelProfilesSection } from "./settings/ModelProfilesSection";
import { McpServersSection } from "./settings/mcp";
import { NewChatDefaultsSection } from "./settings/NewChatDefaultsSection";
import { RetrievalSettingsSection } from "./settings/RetrievalSettingsSection";
import { renderCategoryHeading } from "./settings/shared";
import { WebSourcesSection } from "./settings/WebSourcesSection";
import {
  collectHealthInput,
  renderSettingsHealth,
  runHealthAction,
} from "./settings/SettingsHealthSummary";
import { settingsHealth } from "./settings/settingsHealth";
import { revealRow } from "./settings/revealRow";

/** Thin Obsidian settings-tab composition root for focused settings sections. */
export class AttestSettingTab extends PluginSettingTab {
  private unsubscribeCapabilityProbes: (() => void) | null = null;
  private unsubscribeMcpChecks: (() => void) | null = null;
  private readonly fetchedModelsByServerId = new Map<string, DiscoveredModel[]>();
  private metadataRefreshStarted = false;
  private readonly prober: SettingsCapabilityProber;
  private readonly indexProfiles: IndexProfilesSection;
  private readonly chatDeletion: DeleteAllChatsController;
  private redisplayTimer: number | null = null;
  private readonly openRetrievalGroups = new Map<string, boolean>();
  private readonly revealTimers = new Set<number>();

  constructor(
    app: App,
    private readonly plugin: AttestPlugin,
  ) {
    super(app, plugin);
    this.prober = new SettingsCapabilityProber({
      plugin: this.plugin,
      fetchedModelsByServerId: this.fetchedModelsByServerId,
      requestRedisplay: () => {
        if (this.unsubscribeCapabilityProbes !== null) this.redisplay();
      },
    });
    this.chatDeletion = new DeleteAllChatsController({
      app: this.app,
      t: this.plugin.translate,
      getDirection: () => this.plugin.getTranslator().direction,
      deleteAll: () => this.plugin.chatSessions.deleteAllChats(),
      afterDelete: () => this.plugin.reloadChatViewsAfterDeletion(),
      notify: (message) => void new Notice(message),
    });
    this.indexProfiles = new IndexProfilesSection(this.app, this.plugin, () => this.redisplay());
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: this.plugin.translate("settings.tab.heading"),
        aliases: ["AI", "models", "semantic search", "web search", "retrieval", "indexing"],
        render: (setting: Setting, _group: SettingGroup) => {
          setting.settingEl.empty();
          setting.settingEl.addClass("attest-settings-definition");
          this.renderSettings(setting.settingEl);
          return () => this.cleanupRenderedSettings();
        },
      },
    ];
  }

  /**
   * Rebuilds the whole tab. Every section redisplays through here, so the
   * scroll offset is captured and restored around the rebuild: without it a
   * toggle deep in the list throws the user back to the top of the settings.
   */
  display(): void {
    this.renderSettings(this.containerEl);
  }

  private renderSettings(containerEl: HTMLElement): void {
    const scrollTop = this.containerEl.scrollTop;
    this.cleanupRenderedSettings();
    this.unsubscribeCapabilityProbes = this.prober.subscribeAll(() => {
      if (this.redisplayTimer !== null) window.clearTimeout(this.redisplayTimer);
      this.redisplayTimer = window.setTimeout(() => {
        this.redisplayTimer = null;
        this.redisplay();
      }, 0);
    });
    const stopChecks = this.plugin.mcp.catalog.subscribe(() => this.redisplay());
    const stopChanges = this.plugin.mcp.changes.subscribe(() => this.redisplay());
    this.unsubscribeMcpChecks = () => {
      stopChecks();
      stopChanges();
    };
    normalizeSettingsState(this.plugin.settings);
    containerEl.empty();
    containerEl.addClass("attest-settings");
    containerEl.setAttr("dir", this.plugin.getTranslator().direction);

    renderCategoryHeading(containerEl, this.plugin.translate("settings.tab.heading"));
    this.renderQuickStart(containerEl);
    this.renderHealthSummary(containerEl);
    new ModelProfilesSection({
      app: this.app,
      t: this.plugin.translate,
      getDirection: () => this.plugin.getTranslator().direction,
      settings: this.plugin.settings,
      fetchedModelsByServerId: this.fetchedModelsByServerId,
      prober: this.prober,
      saveSettings: () => this.saveSettings(),
      requestRedisplay: () => this.redisplay(),
    }).render(containerEl);
    const mcpHeadingIndex = containerEl.childElementCount;
    new McpServersSection({
      app: this.app,
      t: this.plugin.translate,
      getDirection: () => this.plugin.getTranslator().direction,
      settings: this.plugin.settings,
      desktop: Platform.isDesktop,
      checks: this.plugin.mcp.catalog,
      client: this.plugin.mcp.client,
      approvals: this.plugin.mcp.approvals,
      launchTrust: this.plugin.mcp.launchTrust,
      saveSettings: () => this.saveSettings(),
      requestRedisplay: () => this.redisplay(),
    }).render(containerEl);
    new NewChatDefaultsSection({
      t: this.plugin.translate,
      settings: this.plugin.settings,
      saveSettings: () => this.saveSettings(),
      requestRedisplay: () => this.redisplay(),
    }).render(this.gateHost(containerEl));
    this.renderDataSources(this.gateHost(containerEl));
    new RetrievalSettingsSection({
      app: this.app,
      t: this.plugin.translate,
      getDirection: () => this.plugin.getTranslator().direction,
      settings: this.plugin.settings,
      webIndexUsedBytes: () => this.plugin.chatWebIndexSize(),
      hasActiveChatModel: this.hasActiveChatModel(),
      saveSettings: () => this.saveSettings(),
      requestRedisplay: () => this.redisplay(),
    }).render(containerEl);
    this.renderGeneralSettings(containerEl);
    this.containerEl.scrollTop = scrollTop;
    if (this.plugin.takeRequestedSettingsSection() === "mcp") {
      containerEl.children[mcpHeadingIndex]?.scrollIntoView({ block: "start" });
    }

    if (!this.metadataRefreshStarted) {
      this.metadataRefreshStarted = true;
      void this.prober.refreshMetadataCapabilities();
    }
  }

  hide(): void {
    this.cleanupRenderedSettings();
  }

  private cleanupRenderedSettings(): void {
    if (this.redisplayTimer !== null) {
      window.clearTimeout(this.redisplayTimer);
      this.redisplayTimer = null;
    }
    this.revealTimers.forEach((id) => window.clearTimeout(id));
    this.revealTimers.clear();
    this.unsubscribeCapabilityProbes?.();
    this.unsubscribeCapabilityProbes = null;
    this.unsubscribeMcpChecks?.();
    this.unsubscribeMcpChecks = null;
    this.indexProfiles.dispose();
  }

  private redisplay(): void {
    if (this.unsubscribeCapabilityProbes === null) return;
    const update = Reflect.get(this, "update");
    const render = typeof update === "function" ? update : Reflect.get(this, "display");
    if (typeof render === "function") Reflect.apply(render, this, []);
  }

  /**
   * Saves and lets open chat views pick the change up. The composer builds its
   * model and index lists once, so without this a profile added while a chat is
   * open stays missing from its menus.
   */
  private async saveSettings(): Promise<void> {
    await this.plugin.saveSettings();
    this.plugin.refreshChatViews();
  }

  private hasActiveChatModel(): boolean {
    return this.plugin.settings.chatModelProfiles.some((profile) => !profile.isSuspended);
  }

  private renderHealthSummary(containerEl: HTMLElement): void {
    if (this.plugin.settings.serverProfiles.length === 0) return;
    const t = this.plugin.translate;
    const input = collectHealthInput(this.plugin, this.prober, this.plugin.getTranslator().locale);
    renderSettingsHealth(containerEl, settingsHealth(t, input), {
      t,
      onAction: (action) =>
        void runHealthAction(action, {
          prober: this.prober,
          t,
          reveal: (rowId) =>
            revealRow(containerEl, rowId, (id) => {
              this.revealTimers.add(id);
              return id;
            }),
        }),
    });
  }

  private renderQuickStart(containerEl: HTMLElement): void {
    if (this.plugin.settings.serverProfiles.length > 0) return;
    const banner = containerEl.createDiv({ cls: "attest-settings__quickstart" });
    setIcon(banner.createSpan({ cls: "attest-settings__quickstart-icon" }), "rocket");
    const body = banner.createDiv({ cls: "attest-settings__quickstart-body" });
    body.createDiv({
      cls: "attest-settings__quickstart-title",
      text: this.plugin.translate("settings.tab.quickStart.title"),
    });
    body.createDiv({
      cls: "attest-settings__quickstart-steps",
      text: this.plugin.translate("settings.tab.quickStart.steps"),
    });
    const action = body.createEl("button", {
      cls: "mod-cta attest-settings__quickstart-action",
      text: this.plugin.translate("settings.tab.setup.action"),
    });
    action.addEventListener("click", () => this.plugin.openOnboarding(() => this.redisplay()));
  }

  private gateHost(containerEl: HTMLElement): HTMLElement {
    if (this.hasActiveChatModel()) return containerEl;
    const section = containerEl.createDiv({ cls: "attest-settings__gated-section" });
    const hint = section.createDiv({ cls: "attest-settings__gate-hint" });
    setIcon(hint.createSpan({ cls: "attest-settings__gate-hint-icon" }), "info");
    hint.createSpan({ text: this.plugin.translate("settings.tab.gateHint") });
    return section.createDiv({
      cls: "attest-settings__gated-content is-disabled",
      attr: { "aria-disabled": "true", inert: "" },
    });
  }

  private renderDataSources(host: HTMLElement): void {
    new DataSourcesSection({
      t: this.plugin.translate,
      indexProfiles: this.indexProfiles,
      webSources: new WebSourcesSection({
        app: this.app,
        t: this.plugin.translate,
        getDirection: () => this.plugin.getTranslator().direction,
        getSettings: () => this.plugin.settings,
        saveSettings: () => this.saveSettings(),
        requestRedisplay: () => this.redisplay(),
        getSourceIssue: (sourceId) => this.plugin.webSourceHealth.getIssue(sourceId),
        resetSourceIssue: (sourceId) => this.plugin.webSourceHealth.reset(sourceId),
      }),
    }).render(host);
  }

  private renderGeneralSettings(containerEl: HTMLElement): void {
    new GeneralSettingsSection({
      t: this.plugin.translate,
      language: {
        t: this.plugin.translate,
        getLanguage: () => this.plugin.settings.uiLanguage,
        setLanguage: (value) => {
          this.plugin.settings.uiLanguage = value;
        },
        saveSettings: () => this.saveSettings(),
        applyLanguage: () => this.plugin.applyUiLanguage(),
        requestRedisplay: () => this.redisplay(),
        refreshChatViews: () => this.plugin.refreshChatViews(),
      },
      setup:
        this.plugin.settings.serverProfiles.length === 0
          ? undefined
          : { onRun: () => this.plugin.openOnboarding(() => this.redisplay()) },
      deleteAllChats: () => this.chatDeletion.request(),
      getSystemPromptAdditions: () => this.plugin.settings.systemPromptAdditions,
      setSystemPromptAdditions: (value) => {
        this.plugin.settings.systemPromptAdditions = value;
      },
      isDebugMode: () => this.plugin.settings.debugMode,
      setDebugMode: (value) => {
        this.plugin.settings.debugMode = value;
      },
      getResearchExportFolder: () => this.plugin.settings.researchExportFolder,
      setResearchExportFolder: (value) => {
        this.plugin.settings.researchExportFolder = value;
      },
      saveSettings: () => this.saveSettings(),
      refreshChatViews: () => this.plugin.refreshChatViews(),
      groupState: {
        isOpen: (id, fallback) => this.openRetrievalGroups.get(id) ?? fallback,
        setOpen: (id, open) => void this.openRetrievalGroups.set(id, open),
      },
    }).render(containerEl);
  }
}
