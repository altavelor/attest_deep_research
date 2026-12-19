import {
  canDeleteEmbeddingModelProfile,
  canDeleteServerProfile,
  mergeChatProfileSettingsPreservingProbe,
} from "@adapters/settings";
import { App, Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { ModelProfileModal } from "./ModelProfileModal";
import { ServerProfileModal } from "./ServerProfileModal";
import { SettingsCapabilityProber } from "./SettingsCapabilityProber";
import { chatModelRowStatus, embeddingRowStatus, serverRowStatus } from "./rowStatus";
import { renderGroupHeader, renderSettingRow } from "./settingRow";
import { renderCategoryHeading } from "./shared";
import type {
  AttestSettings,
  CapabilityVerificationState,
  ChatModelProfile,
  DiscoveredModel,
  ServerProfile,
} from "@adapters/settings";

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
  private readonly pendingChatTests = new Set<string>();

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
    const { settings, prober, t } = this.options;
    const group = containerEl.createEl("section");
    renderGroupHeader(group, {
      title: t("settings.models.chat.title"),
      action: { label: t("settings.models.chat.addAction"), onClick: () => this.openChatModal() },
    });

    for (const profile of settings.chatModelProfiles) {
      const capability = prober.statusFor(profile);
      const testing = isCapabilityTesting(capability);
      const showTest = capability.tools !== "verified" && capability.tools !== "advertised";
      const testCapabilities = () => this.testChatModel(profile.id);
      const testLabel = t("settings.models.chat.menuTest");
      const serverName = settings.serverProfiles.find(
        (server) => server.id === profile.serverProfileId,
      )?.name;

      renderSettingRow(group, {
        t,
        id: `chat:${profile.id}`,
        name: profile.name,
        badge:
          settings.newChatDefaults.chatModelProfileId === profile.id
            ? { label: t("settings.models.chat.defaultBadge") }
            : undefined,
        status: chatModelRowStatus(t, { profile, serverName, capability }),
        control: showTest
          ? (setting) =>
              setting.addButton((button) => {
                button
                  .setButtonText(t("settings.models.chat.testAction"))
                  .setTooltip(testing ? t("settings.models.chat.testingLabel") : testLabel)
                  .setDisabled(testing)
                  .onClick(testCapabilities);
                button.buttonEl.addClass("attest-settings__test-capabilities-action");
                if (testing) button.buttonEl.addClass("is-testing");
              })
          : undefined,
        menu: [
          {
            title: testLabel,
            icon: "flask-conical",
            disabled: testing,
            onClick: testCapabilities,
          },
          {
            title: t("settings.row.delete"),
            icon: "trash-2",
            destructive: true,
            onClick: async () => {
              settings.chatModelProfiles = settings.chatModelProfiles.filter(
                (candidate) => candidate.id !== profile.id,
              );
              await this.saveAndRedisplay();
            },
          },
        ],
        onEdit: () => this.openChatModal(profile),
      });
    }
  }

  private async testChatModel(id: string): Promise<void> {
    const { settings, prober, t } = this.options;
    const findProfile = () => settings.chatModelProfiles.find((candidate) => candidate.id === id);
    const profile = findProfile();
    if (
      !profile ||
      this.pendingChatTests.has(id) ||
      isCapabilityTesting(prober.statusFor(profile))
    ) {
      return;
    }

    this.pendingChatTests.add(id);
    try {
      await prober.refreshMetadataCapabilities();
      const current = findProfile();
      if (!current || isCapabilityTesting(prober.statusFor(current))) return;
      prober.startChatProfileProbes(id, true);
      new Notice(t("settings.models.chat.testingNotice", { profile: current.name }));
    } catch {
      new Notice(t("settings.prober.capabilityDetectionFailed", { profile: profile.name }));
    } finally {
      this.pendingChatTests.delete(id);
    }
  }

  private openChatModal(profile?: ChatModelProfile): void {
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
    const group = containerEl.createEl("section");
    const addLabel = t("settings.models.embedding.addAction");
    const onAdd = () => this.openEmbeddingModal();
    renderGroupHeader(group, {
      title: t("settings.models.embedding.title"),
      action: { label: addLabel, onClick: onAdd },
    });

    if (!settings.embeddingModelProfiles.length) {
      renderSettingRow(group, {
        t,
        name: t("settings.models.embedding.empty"),
        control: (setting) =>
          setting.addButton((button) => button.setButtonText(addLabel).setCta().onClick(onAdd)),
      });
      return;
    }

    for (const profile of settings.embeddingModelProfiles) {
      const isDefault = settings.activeEmbeddingModelProfileId === profile.id;
      const canDelete = canDeleteEmbeddingModelProfile(settings, profile.id);
      const serverName = settings.serverProfiles.find(
        (server) => server.id === profile.serverProfileId,
      )?.name;

      renderSettingRow(group, {
        t,
        id: `embedding:${profile.id}`,
        name: profile.name,
        badge: isDefault
          ? {
              label: t("settings.models.embedding.defaultBadge"),
              title: t("settings.models.embedding.defaultBadgeTitle"),
            }
          : undefined,
        status: embeddingRowStatus(t, { profile, serverName }),
        menu: [
          {
            title: t("settings.models.embedding.setDefaultAction"),
            icon: "star",
            disabled: profile.isSuspended || isDefault,
            disabledReason: isDefault ? t("settings.models.embedding.defaultAction") : undefined,
            onClick: async () => {
              const current = settings.embeddingModelProfiles.find(
                (candidate) => candidate.id === profile.id,
              );
              if (
                !current ||
                current.isSuspended ||
                settings.activeEmbeddingModelProfileId === current.id
              ) {
                return;
              }
              settings.activeEmbeddingModelProfileId = current.id;
              await this.saveAndRedisplay();
            },
          },
          {
            title: t("settings.row.delete"),
            icon: "trash-2",
            destructive: true,
            disabled: !canDelete,
            disabledReason: canDelete
              ? undefined
              : t("settings.models.embedding.deleteBlockedTooltip"),
            onClick: async () => {
              if (!canDeleteEmbeddingModelProfile(settings, profile.id)) return;
              settings.embeddingModelProfiles = settings.embeddingModelProfiles.filter(
                (candidate) => candidate.id !== profile.id,
              );
              await this.saveAndRedisplay();
            },
          },
        ],
        onEdit: () => this.openEmbeddingModal(profile),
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

function isCapabilityTesting(capability: CapabilityVerificationState): boolean {
  return capability.tools === "testing" || capability.agent === "testing";
}
