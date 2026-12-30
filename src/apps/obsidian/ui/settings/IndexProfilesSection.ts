import type AttestPlugin from "@apps/obsidian/main";
import type { IndexProfile } from "@adapters/indexing";
import { MAX_INDEX_PROFILE_COUNT, getActiveIndexProfile } from "@adapters/settings";
import { App, Notice, Platform, Setting } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { IndexProfileModal } from "./IndexProfileModal";
import { IndexReportModal } from "./IndexReportModal";
import { IndexRunModal } from "./IndexRunModal";
import type { EnrichmentPendingAction, IndexPendingAction } from "./indexProfileStatus";
import { indexRowStatus } from "./indexRowStatus";
import { renderGroupHeader, renderSettingRow } from "./settingRow";

export class IndexProfilesSection {
  private unsubscribeIndexing: (() => void) | null = null;
  private unsubscribeEnrichment: (() => void) | null = null;
  private readonly pendingIndexActions = new Map<string, IndexPendingAction>();
  private readonly pendingEnrichmentActions = new Map<string, EnrichmentPendingAction>();

  constructor(
    private readonly app: App,
    private readonly plugin: AttestPlugin,
    private readonly requestRedisplay: () => void,
  ) {}

  private get t(): Translate {
    return this.plugin.translate;
  }

  dispose(): void {
    this.unsubscribeIndexing?.();
    this.unsubscribeIndexing = null;
    this.unsubscribeEnrichment?.();
    this.unsubscribeEnrichment = null;
  }

  render(host: HTMLElement, options?: { heading?: boolean }): void {
    this.dispose();
    const t = this.t;
    if (options?.heading !== false)
      new Setting(host).setName(t("settings.indexing.heading")).setHeading();
    renderGroupHeader(host, {
      title: t("settings.indexProfiles.group"),
      action: {
        label: t("settings.indexProfiles.add"),
        disabled: this.plugin.settings.indexProfiles.length >= MAX_INDEX_PROFILE_COUNT,
        onClick: () => this.openAddModal(),
      },
    });
    const rows = host.createDiv();
    const renderRows = () => {
      rows.empty();
      this.renderRows(rows);
    };
    renderRows();
    this.unsubscribeIndexing = this.plugin.indexing.subscribeAll(renderRows);
    this.unsubscribeEnrichment = this.plugin.enrichment.subscribeAll(renderRows);
  }

  private renderRows(host: HTMLElement): void {
    const t = this.t;
    const busy = this.plugin.indexing.getBusyProfileId();
    const locale = this.plugin.getTranslator().locale;
    const nowMs = Date.now();
    for (const profile of this.plugin.settings.indexProfiles) {
      const id = profile.id;
      const indexing = this.plugin.indexing.getState(id);
      const enrichment = this.plugin.enrichment.getState(id);
      this.syncPending(id, indexing.status, indexing.activeOperation, enrichment.status);
      const pendingIndexAction = this.pendingIndexActions.get(id);
      const pendingEnrichmentAction = this.pendingEnrichmentActions.get(id);
      const pending = this.isPending(id);
      const busyElsewhere = busy !== undefined && busy !== id;
      const action = this.primaryAction(profile, {
        indexing: indexing.status,
        enriching: enrichment.status === "running",
        busyElsewhere,
        pending,
      });

      renderSettingRow(host, {
        t,
        id: `index:${id}`,
        name: profile.name,
        status: indexRowStatus(t, {
          profile,
          indexing,
          enrichment,
          pendingIndexAction,
          pendingEnrichmentAction,
          locale,
          nowMs,
        }),
        control: action.menuIcon
          ? undefined
          : (setting) =>
              setting.addButton((button) => {
                button
                  .setButtonText(action.text)
                  .setTooltip(action.label)
                  .setDisabled(action.disabled)
                  .onClick(action.onClick);
              }),
        menu: [
          ...(action.menuIcon
            ? [
                {
                  title: action.text,
                  icon: action.menuIcon,
                  disabled: action.disabled,
                  onClick: action.onClick,
                },
              ]
            : []),
          {
            title: t("settings.indexProfiles.menuReport"),
            icon: "file-text",
            disabled: pending,
            onClick: async () => {
              if (!this.isPending(id)) await this.openReportModal(profile);
            },
          },
          {
            title: t("settings.row.delete"),
            icon: "trash",
            destructive: true,
            disabled: pending,
            onClick: async () => {
              if (!this.isPending(id)) await this.delete(id);
            },
          },
        ],
        editDisabled: pending,
        onEdit: () => {
          if (!this.isPending(id)) this.openEditModal(profile);
        },
      });
    }
  }

  private primaryAction(
    profile: IndexProfile,
    state: {
      indexing: ReturnType<AttestPlugin["indexing"]["getState"]>["status"];
      enriching: boolean;
      busyElsewhere: boolean;
      pending: boolean;
    },
  ): { text: string; label: string; disabled: boolean; onClick: () => void; menuIcon?: string } {
    const t = this.t;
    const id = profile.id;
    if (state.enriching) {
      const label = t("settings.indexProfiles.action.stopMetadata");
      return {
        text: label,
        label,
        disabled: state.pending,
        onClick: () => this.stopEnrichment(id),
      };
    }

    const paused = state.indexing === "paused";
    const busy = state.busyElsewhere || state.pending;
    if (state.indexing === "indexing" || paused) {
      return {
        text: t(paused ? "settings.indexProfiles.continue" : "settings.indexProfiles.pause"),
        label: t(
          paused
            ? "settings.indexProfiles.action.continueIndexing"
            : "settings.indexProfiles.action.pauseIndexing",
        ),
        disabled: busy,
        onClick: () => (paused ? void this.plugin.indexing.resume(id) : this.pause(id)),
      };
    }

    return {
      text: t(profile.lastIndexedAt ? "settings.indexRun.update" : "settings.indexRun.start"),
      ...(profile.lastIndexedAt ? { menuIcon: "refresh-cw" } : {}),
      label: t(
        profile.lastIndexedAt
          ? "settings.indexProfiles.action.updateIndex"
          : "settings.indexProfiles.action.startIndexing",
      ),
      disabled: profile.isSuspended === true || busy,
      onClick: () => void this.openRunModal(profile),
    };
  }

  private isPending(id: string): boolean {
    return this.pendingIndexActions.has(id) || this.pendingEnrichmentActions.has(id);
  }

  private syncPending(
    id: string,
    status: string,
    activeOperation: string | undefined,
    enrichmentStatus: string,
  ): void {
    if (
      this.pendingIndexActions.get(id) === "pausing" &&
      !(status === "indexing" || activeOperation)
    )
      this.pendingIndexActions.delete(id);
    if (this.pendingEnrichmentActions.get(id) === "stopping" && enrichmentStatus !== "running")
      this.pendingEnrichmentActions.delete(id);
  }
  private pause(id: string): void {
    this.pendingIndexActions.set(id, "pausing");
    this.plugin.indexing.pause(id);
  }
  private stopEnrichment(id: string): void {
    this.pendingEnrichmentActions.set(id, "stopping");
    this.plugin.enrichment.cancel(id);
    this.requestRedisplay();
  }
  private openAddModal(): void {
    const t = this.t;
    const settings = this.plugin.settings;
    if (settings.indexProfiles.length >= MAX_INDEX_PROFILE_COUNT) {
      new Notice(t("settings.indexProfiles.notice.maxProfiles", { max: MAX_INDEX_PROFILE_COUNT }));
      return;
    }
    if (!settings.embeddingModelProfiles.some((profile) => !profile.isSuspended)) {
      new Notice(t("settings.indexProfiles.notice.embeddingRequired"));
      return;
    }
    new IndexProfileModal(this.app, {
      t,
      getDirection: () => this.plugin.getTranslator().direction,
      profiles: settings.indexProfiles,
      embeddingModels: settings.embeddingModelProfiles,
      defaultEmbeddingModelProfileId: settings.activeEmbeddingModelProfileId,
      onSave: async (profile) => {
        settings.indexProfiles.push(profile);
        if (!settings.newChatDefaults.indexProfileId || getActiveIndexProfile(settings).isSuspended)
          settings.newChatDefaults.indexProfileId = profile.id;
        await this.saveAndRedisplay();
      },
    }).open();
  }
  private openEditModal(profile: IndexProfile): void {
    new IndexProfileModal(this.app, {
      t: this.t,
      getDirection: () => this.plugin.getTranslator().direction,
      profile,
      profiles: this.plugin.settings.indexProfiles,
      embeddingModels: this.plugin.settings.embeddingModelProfiles,
      onSave: async (updated) => {
        Object.assign(profile, updated, { updatedAt: new Date().toISOString() });
        await this.plugin.saveSettings();
        this.plugin.markIndexStale(profile.id);
        this.requestRedisplay();
      },
    }).open();
  }
  private async delete(id: string): Promise<void> {
    this.plugin.settings.indexProfiles = this.plugin.settings.indexProfiles.filter(
      (profile) => profile.id !== id,
    );
    await this.saveAndRedisplay();
  }
  private async openRunModal(profile: IndexProfile): Promise<void> {
    const t = this.t;
    const embeddings = this.plugin.settings.embeddingModelProfiles.filter(
      (item) => !item.isSuspended,
    );
    if (embeddings.length === 0) {
      new Notice(t("settings.indexProfiles.notice.embeddingRequiredForRun"));
      return;
    }
    const chats = this.plugin.settings.chatModelProfiles.filter((item) => !item.isSuspended);
    const metadata = profile.lastIndexedAt ? await this.plugin.loadIndexMetadata(profile.id) : [];
    const hasMetadata = metadata.length > 0;
    if (hasMetadata && !profile.lastEnrichedAt) {
      const latest = metadata
        .map((item) => item.extraction.extractedAt)
        .sort()
        .at(-1);
      if (latest) {
        profile.lastEnrichedAt = latest;
        await this.plugin.saveSettings();
      }
    }
    new IndexRunModal(this.app, {
      t,
      getDirection: () => this.plugin.getTranslator().direction,
      profile,
      hasMetadata,
      embeddingModels: embeddings,
      chatModels: chats,
      defaultChatModelProfileId: this.plugin.settings.newChatDefaults.chatModelProfileId,
      isMobile: Platform.isMobile,
      onSubmit: (plan) => {
        if (plan.metadata && chats.length === 0) {
          new Notice(t("settings.indexProfiles.notice.chatRequiredForMetadata"));
          return;
        }
        void this.plugin.runIndexPlan(profile.id, plan);
      },
    }).open();
  }
  private async openReportModal(profile: IndexProfile): Promise<void> {
    try {
      const report = await this.plugin.loadIndexReport(profile.id);
      const metadata = await this.plugin.loadIndexMetadata(profile.id);
      const summaries = await this.plugin.loadIndexSummaries(profile.id);
      new IndexReportModal(this.app, {
        t: this.t,
        getDirection: () => this.plugin.getTranslator().direction,
        getLocale: () => this.plugin.getTranslator().locale,
        profile,
        report,
        metadata,
        summaries,
      }).open();
    } catch (error) {
      new Notice(
        error instanceof Error
          ? error.message
          : this.t("settings.indexProfiles.notice.reportFailed"),
      );
    }
  }
  private async saveAndRedisplay(): Promise<void> {
    await this.plugin.saveSettings();
    this.requestRedisplay();
  }
}
