import { DiscoveredModel } from "@adapters/settings";
import {
  capabilityTags,
  canDeleteEmbeddingModelProfile,
  canDeleteServerProfile,
  mergeChatProfileSettingsPreservingProbe,
} from "@adapters/settings";
import { App, Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { formatCapabilityStatus } from "./capabilityStatusText";
import { ModelProfileModal } from "./ModelProfileModal";
import { renderProfileList, renderProfileListItem } from "./ProfileListRenderer";
import { ServerProfileModal } from "./ServerProfileModal";
import { SettingsCapabilityProber } from "./SettingsCapabilityProber";
import { serverRowStatus } from "./rowStatus";
import { renderGroupHeader, renderSettingRow } from "./settingRow";
import { renderCategoryHeading, statusForProfile } from "./shared";
import type { AttestSettings, ServerProfile } from "@adapters/settings";

export interface ModelProfilesSectionOptions {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  settings: AttestSettings;
  fetchedModelsByServerId: Map<string, DiscoveredModel[]>;
  prober: SettingsCapabilityProber;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;
}

/** Renders and manages server, chat-model, and embedding-model profiles. */
export class ModelProfilesSection {
  constructor(private readonly options: ModelProfilesSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    renderCategoryHeading(containerEl, t("settings.models.heading"), t("settings.models.desc"));
    this.renderServers(containerEl);
    this.renderChatModels(containerEl);
    this.renderEmbeddingModels(containerEl);
  }

  private renderServers(containerEl: HTMLElement): void {
    const { settings, t, fetchedModelsByServerId } = this.options;
    const group = containerEl.createEl("section");
    const addLabel = t("settings.models.server.addAction");
    const onAdd = () => this.openServerModal();
    renderGroupHeader(group, {
      title: t("settings.models.server.title"),
      action: { label: addLabel, onClick: onAdd },
    });

    if (!settings.serverProfiles.length) {
      renderSettingRow(group, {
        t,
        name: t("settings.models.server.empty"),
        control: (setting) =>
          setting.addButton((button) => button.setButtonText(addLabel).setCta().onClick(onAdd)),
      });
      return;
    }

    for (const profile of settings.serverProfiles) {
      const canDelete = canDeleteServerProfile(settings, profile.id);
      renderSettingRow(group, {
        t,
        id: `server:${profile.id}`,
        name: profile.name,
        status: serverRowStatus(t, profile, fetchedModelsByServerId.get(profile.id)?.length),
        onEdit: () => this.openServerModal(profile),
        menu: [
          {
            title: t("settings.row.delete"),
            icon: "trash-2",
            destructive: true,
            disabled: !canDelete,
            disabledReason: canDelete
              ? undefined
              : t("settings.models.server.deleteBlockedTooltip"),
            onClick: async () => {
              if (!canDeleteServerProfile(settings, profile.id)) return;
              settings.serverProfiles = settings.serverProfiles.filter(
                (candidate) => candidate.id !== profile.id,
              );
              await this.saveAndRedisplay();
            },
          },
        ],
      });
    }
  }

  private openServerModal(profile?: ServerProfile): void {
    const { app, t, getDirection, settings, fetchedModelsByServerId } = this.options;
    new ServerProfileModal(app, {
      t,
      getDirection,
      profile,
      profiles: settings.serverProfiles,
      onSave: async (saved) => {
        if (profile) {
          Object.assign(profile, saved, { updatedAt: new Date().toISOString() });
          fetchedModelsByServerId.delete(profile.id);
        } else {
          settings.serverProfiles.push(saved);
        }
        await this.saveAndRedisplay();
      },
    }).open();
  }

  private renderChatModels(containerEl: HTMLElement): void {
    const { settings, t } = this.options;
    const listEl = renderProfileList(t, containerEl, t("settings.models.chat.title"), () =>
      this.openChatModal(),
    );
    for (const profile of settings.chatModelProfiles) {
      const capability = this.options.prober.statusFor(profile);
      const isTesting = capability.tools === "testing" || capability.agent === "testing";
      renderProfileListItem(listEl, {
        t,
        name: profile.name,
        tags: capabilityTags(profile),
        status: statusForProfile(t, profile),
        onEdit: () => this.openChatModal(profile),
        extraActions: [
          {
            icon: "flask-conical",
            className: `attest-settings__test-capabilities-action${isTesting ? " is-testing" : ""}`,
            label: isTesting
              ? t("settings.models.chat.testingLabel")
              : formatCapabilityStatus(t, capability),
            disabled: isTesting,
            onClick: async () => {
              if (isTesting) return;
              await this.options.prober.refreshMetadataCapabilities();
              this.options.prober.startChatProfileProbes(profile.id, true);
              new Notice(t("settings.models.chat.testingNotice", { profile: profile.name }));
            },
          },
        ],
        canDelete: true,
        deleteTooltip: t("settings.models.chat.deleteTooltip"),
        onDelete: async () => {
          settings.chatModelProfiles = settings.chatModelProfiles.filter(
            (candidate) => candidate.id !== profile.id,
          );
          await this.saveAndRedisplay();
        },
      });
    }
  }

  private openChatModal(profile?: AttestSettings["chatModelProfiles"][number]): void {
    const { settings } = this.options;
    new ModelProfileModal(this.options.app, {
      t: this.options.t,
      getDirection: this.options.getDirection,
      kind: "chat",
      profile,
      servers: settings.serverProfiles,
      profiles: settings.chatModelProfiles,
      fetchedModelsByServerId: this.options.fetchedModelsByServerId,
      fetchModels: (server) => this.options.prober.fetchModelsForServer(server, "chat"),
      fetchContextLength: (server, name) =>
        this.options.prober.fetchContextLengthForModel(server, name),
      onSave: async (saved) => {
        const index = settings.chatModelProfiles.findIndex(
          (candidate) => candidate.id === saved.id,
        );
        if (index < 0) settings.chatModelProfiles.push(saved);
        else
          Object.assign(
            settings.chatModelProfiles[index],
            profile ? mergeChatProfileSettingsPreservingProbe(profile, saved) : saved,
            { updatedAt: new Date().toISOString() },
          );
        if (settings.chatModelProfiles.length === 1)
          settings.newChatDefaults.chatModelProfileId = saved.id;
        await this.saveAndRedisplay();
      },
      onTest: async (saved) => this.options.prober.startChatProfileProbes(saved.id, true),
      getCapabilityStatus: (id) =>
        this.options.prober.statusFor(
          settings.chatModelProfiles.find((candidate) => candidate.id === id) ?? profile!,
        ),
      subscribeCapabilityStatus: (listener) => this.options.prober.subscribeAll(listener),
      resolveProfile: (id) => settings.chatModelProfiles.find((candidate) => candidate.id === id),
    }).open();
  }

  private renderEmbeddingModels(containerEl: HTMLElement): void {
    const { settings, t } = this.options;
    const listEl = renderProfileList(t, containerEl, t("settings.models.embedding.title"), () =>
      this.openEmbeddingModal(),
    );
    for (const profile of settings.embeddingModelProfiles) {
      const canDelete = canDeleteEmbeddingModelProfile(settings, profile.id);
      renderProfileListItem(listEl, {
        t,
        name: profile.name,
        status:
          settings.activeEmbeddingModelProfileId === profile.id && !profile.isSuspended
            ? {
                kind: "is-default",
                label: t("settings.models.embedding.defaultBadge"),
                title: t("settings.models.embedding.defaultBadgeTitle"),
              }
            : statusForProfile(t, profile),
        onEdit: () => this.openEmbeddingModal(profile),
        extraActions: [
          {
            icon: "star",
            className: "attest-settings__default-action",
            label:
              settings.activeEmbeddingModelProfileId === profile.id
                ? t("settings.models.embedding.defaultAction")
                : t("settings.models.embedding.setDefaultAction"),
            disabled:
              profile.isSuspended === true || settings.activeEmbeddingModelProfileId === profile.id,
            onClick: async () => {
              settings.activeEmbeddingModelProfileId = profile.id;
              await this.saveAndRedisplay();
            },
          },
        ],
        canDelete,
        deleteTooltip: canDelete
          ? t("settings.models.embedding.deleteTooltip")
          : t("settings.models.embedding.deleteBlockedTooltip"),
        onDelete: async () => {
          if (!canDeleteEmbeddingModelProfile(settings, profile.id)) {
            new Notice(t("settings.models.embedding.deleteBlockedNotice"));
            return;
          }
          settings.embeddingModelProfiles = settings.embeddingModelProfiles.filter(
            (candidate) => candidate.id !== profile.id,
          );
          await this.saveAndRedisplay();
        },
      });
    }
  }

  private openEmbeddingModal(profile?: AttestSettings["embeddingModelProfiles"][number]): void {
    const { settings } = this.options;
    new ModelProfileModal(this.options.app, {
      t: this.options.t,
      getDirection: this.options.getDirection,
      kind: "embedding",
      profile,
      servers: settings.serverProfiles,
      profiles: settings.embeddingModelProfiles,
      fetchedModelsByServerId: this.options.fetchedModelsByServerId,
      fetchModels: (server) => this.options.prober.fetchModelsForServer(server, "embedding"),
      onSave: async (saved) => {
        const existing = settings.embeddingModelProfiles.find(
          (candidate) => candidate.id === saved.id,
        );
        if (existing) Object.assign(existing, saved, { updatedAt: new Date().toISOString() });
        else settings.embeddingModelProfiles.push(saved);
        await this.saveAndRedisplay();
        this.options.prober.startEmbeddingProfileProbe(saved.id);
      },
    }).open();
  }

  private async saveAndRedisplay(): Promise<void> {
    await this.options.saveSettings();
    this.options.requestRedisplay();
  }
}
