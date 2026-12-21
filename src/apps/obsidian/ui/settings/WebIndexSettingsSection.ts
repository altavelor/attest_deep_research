import { Setting } from "obsidian";

import type { MessageKey, Translate } from "@adapters/i18n";
import {
  type AttestSettings,
  clampWebIndexLimit,
  resolvePageReaderModel,
  resolveWebIndexModel,
  type PageReaderModelIssue,
  WEB_INDEX_BYTES_PER_MB,
  WEB_INDEX_CHAT_LIMIT_MB,
  WEB_INDEX_TOTAL_LIMIT_MB,
  type WebIndexLimitRange,
  type WebIndexModelIssue,
} from "@adapters/settings";

export interface WebIndexSettingsSectionOptions {
  t: Translate;
  settings: AttestSettings;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;
  usedBytes?: () => Promise<number>;
}

const FROM_INDEX_PROFILE = "profile";
const EMBEDDING_PREFIX = "embedding:";

const ISSUE_MESSAGE_KEYS: Record<WebIndexModelIssue, MessageKey> = {
  missing: "settings.retrieval.webIndex.model.issue.missing",
  "no-server": "settings.retrieval.webIndex.model.issue.noServer",
  suspended: "settings.retrieval.webIndex.model.issue.suspended",
  "no-model": "settings.retrieval.webIndex.model.issue.noModel",
  "no-embeddings": "settings.retrieval.webIndex.model.issue.noEmbeddings",
};

const PAGE_READER_ISSUE_KEYS: Record<PageReaderModelIssue, MessageKey> = {
  missing: "settings.retrieval.pageReader.issue.missing",
  "no-server": "settings.retrieval.pageReader.issue.noServer",
  suspended: "settings.retrieval.pageReader.issue.suspended",
  "no-model": "settings.retrieval.pageReader.issue.noModel",
};

/** Renders the page reading model, the web index switch, and the embedding model and size limits that depend on it. */
export class WebIndexSettingsSection {
  constructor(private readonly options: WebIndexSettingsSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t } = this.options;
    this.renderPageReader(containerEl);
    new Setting(containerEl)
      .setName(t("settings.retrieval.webIndex.enabled.name"))
      .setDesc(t("settings.retrieval.webIndex.enabled.desc"))
      .addToggle((toggle) =>
        toggle.setValue(this.options.settings.webIndex.enabled).onChange(async (value) => {
          this.options.settings.webIndex.enabled = value;
          await this.options.saveSettings();
          this.options.requestRedisplay();
        }),
      );
    this.renderModel(containerEl);
    this.renderLimit(containerEl, "chatLimitMb", WEB_INDEX_CHAT_LIMIT_MB, {
      name: t("settings.retrieval.webIndex.chatLimit.name"),
      desc: t("settings.retrieval.webIndex.chatLimit.desc"),
    });
    const total = this.renderLimit(containerEl, "totalLimitMb", WEB_INDEX_TOTAL_LIMIT_MB, {
      name: t("settings.retrieval.webIndex.totalLimit.name"),
      desc: t("settings.retrieval.webIndex.totalLimit.desc"),
    });
    void this.showUsage(total);
  }

  private renderPageReader(containerEl: HTMLElement): void {
    const { t, settings } = this.options;
    const chosen = settings.pageReaderModelProfileId ?? "";
    const setting = new Setting(containerEl)
      .setName(t("settings.retrieval.pageReader.name"))
      .setDesc(t("settings.retrieval.pageReader.desc"))
      .addDropdown((dropdown) => {
        dropdown.addOption("", t("settings.retrieval.pageReader.fromRun"));
        for (const profile of settings.chatModelProfiles) {
          dropdown.addOption(profile.id, profile.name);
        }
        if (chosen && !settings.chatModelProfiles.some(({ id }) => id === chosen)) {
          dropdown.addOption(chosen, t("settings.retrieval.webIndex.model.deletedOption"));
        }
        dropdown.setValue(chosen).onChange(async (value) => {
          if (value) settings.pageReaderModelProfileId = value;
          else delete settings.pageReaderModelProfileId;
          await this.options.saveSettings();
          this.options.requestRedisplay();
        });
      });
    const choice = resolvePageReaderModel(settings);
    if (!choice.issue) return;
    setting.descEl.createDiv({
      cls: "attest-settings__web-index-issue",
      text: t(PAGE_READER_ISSUE_KEYS[choice.issue], {
        reason: choice.reason ?? t("settings.status.suspended"),
      }),
      attr: { role: "alert" },
    });
  }

  private renderModel(containerEl: HTMLElement): void {
    const { t, settings } = this.options;
    const { enabled, model, embeddingModelProfileId = "" } = settings.webIndex;
    const chosen = model === "embedding";
    const setting = new Setting(containerEl)
      .setName(t("settings.retrieval.webIndex.model.name"))
      .setDesc(t("settings.retrieval.webIndex.model.desc"))
      .setDisabled(!enabled)
      .addDropdown((dropdown) => {
        dropdown.addOption(
          FROM_INDEX_PROFILE,
          t("settings.retrieval.webIndex.model.fromIndexProfile"),
        );
        for (const profile of settings.embeddingModelProfiles) {
          dropdown.addOption(`${EMBEDDING_PREFIX}${profile.id}`, profile.name);
        }
        if (
          chosen &&
          !settings.embeddingModelProfiles.some(({ id }) => id === embeddingModelProfileId)
        ) {
          dropdown.addOption(
            `${EMBEDDING_PREFIX}${embeddingModelProfileId}`,
            t("settings.retrieval.webIndex.model.deletedOption"),
          );
        }
        dropdown
          .setValue(chosen ? `${EMBEDDING_PREFIX}${embeddingModelProfileId}` : FROM_INDEX_PROFILE)
          .setDisabled(!enabled)
          .onChange((value) => this.chooseModel(value));
      });
    setting.settingEl.addClass("attest-settings__dependent");
    if (!enabled || !chosen) return;
    const choice = resolveWebIndexModel(settings);
    if (!choice.issue) return;
    setting.descEl.createDiv({
      cls: "attest-settings__web-index-issue",
      text: t(ISSUE_MESSAGE_KEYS[choice.issue], {
        reason: choice.reason ?? t("settings.status.suspended"),
      }),
      attr: { role: "alert" },
    });
  }

  private async chooseModel(value: string): Promise<void> {
    const { webIndex } = this.options.settings;
    if (value === FROM_INDEX_PROFILE) {
      webIndex.model = "profile";
    } else {
      webIndex.model = "embedding";
      webIndex.embeddingModelProfileId = value.slice(EMBEDDING_PREFIX.length);
    }
    await this.options.saveSettings();
    this.options.requestRedisplay();
  }

  private renderLimit(
    containerEl: HTMLElement,
    key: "chatLimitMb" | "totalLimitMb",
    range: WebIndexLimitRange,
    labels: { name: string; desc: string },
  ): Setting {
    const { enabled } = this.options.settings.webIndex;
    const setting = new Setting(containerEl)
      .setName(labels.name)
      .setDesc(labels.desc)
      .setDisabled(!enabled);
    setting.settingEl.addClass("attest-settings__dependent");
    const { t } = this.options;
    const label = (value: number | string) =>
      t("settings.retrieval.webIndex.megabytes", { value: String(value) });
    setting.addSlider((slider) => {
      const { sliderEl } = slider;
      slider
        .setLimits(range.min, range.max, range.step)
        .setValue(this.options.settings.webIndex[key])
        .setDisabled(!enabled);
      sliderEl.addClass("attest-settings__limit-slider");
      sliderEl.setAttribute("aria-label", labels.name);
      sliderEl.addEventListener("input", () => value.setText(label(sliderEl.value)));
      sliderEl.addEventListener("change", () => void this.commitLimit(sliderEl, key, range, value));
    });
    const value = setting.controlEl.createSpan({
      cls: "attest-settings__limit-value",
      text: label(this.options.settings.webIndex[key]),
    });
    return setting;
  }

  private async commitLimit(
    sliderEl: HTMLInputElement,
    key: "chatLimitMb" | "totalLimitMb",
    range: WebIndexLimitRange,
    valueEl: HTMLElement,
  ): Promise<void> {
    const next = clampWebIndexLimit(Number(sliderEl.value), range) ?? range.fallback;
    sliderEl.value = String(next);
    valueEl.setText(this.options.t("settings.retrieval.webIndex.megabytes", { value: next }));
    this.options.settings.webIndex[key] = next;
    await this.options.saveSettings();
  }

  private async showUsage(setting: Setting): Promise<void> {
    const { t, usedBytes } = this.options;
    const bytes = await usedBytes?.().catch(() => undefined);
    if (bytes === undefined) return;
    const value = (bytes / WEB_INDEX_BYTES_PER_MB).toLocaleString(undefined, {
      maximumFractionDigits: 1,
    });
    setting.setDesc(
      `${t("settings.retrieval.webIndex.totalLimit.desc")} ${t(
        "settings.retrieval.webIndex.totalLimit.used",
        { size: t("settings.retrieval.webIndex.megabytes", { value }) },
      )}`,
    );
  }
}
