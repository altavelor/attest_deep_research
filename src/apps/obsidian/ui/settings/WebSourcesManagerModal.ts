import { App, Modal, Notice } from "obsidian";

import { getWebSourceProfile, upsertWebSourceProfile } from "@adapters/settings";
import type { MessageKey } from "@adapters/i18n";
import { toUserMessage } from "@core/errors";
import {
  areCredentialsComplete,
  isWebSourceActivation,
  isWebSourceActive,
  WEB_SOURCE_CATALOG,
  type WebSourceActivation,
  type WebSourceCategory,
  type WebSourceDescriptor,
} from "@core/web";
import { renderGroupHeader, renderSettingRow, type RowMenuItem } from "./settingRow";
import { WebSourceActivationWriter } from "./webSourceActivation";
import { webSourceRowStatus } from "./webSourceStatus";
import type { WebSourcesSectionContext } from "./webSourcesContext";
import { WebSourceModal } from "./WebSourceModal";

const CATEGORY_MESSAGE_KEYS: Record<WebSourceCategory, MessageKey> = {
  serp: "settings.webSources.category.serp",
  neural: "settings.webSources.category.neural",
  academic: "settings.webSources.category.academic",
  encyclopedia: "settings.webSources.category.encyclopedia",
  community: "settings.webSources.category.community",
  news: "settings.webSources.category.news",
  fetch: "settings.webSources.category.fetch",
  image: "settings.webSources.category.image",
};

const ACTIVATION_SHORT_KEYS: Record<WebSourceActivation, MessageKey> = {
  off: "settings.webSources.activationShort.off",
  auto: "settings.webSources.activationShort.auto",
  always: "settings.webSources.activationShort.always",
};

const ACTIVATION_LONG_KEYS: Record<WebSourceActivation, MessageKey> = {
  off: "settings.webSources.activation.off",
  auto: "settings.webSources.activation.auto",
  always: "settings.webSources.activation.always",
};

/**
 * Dialog listing every catalog source by category with its status, an Off / Auto / Always
 * dropdown for configured sources and a Set up button for the others. Closing it refreshes the
 * summary row.
 */
export class WebSourcesManagerModal extends Modal {
  private readonly writer: WebSourceActivationWriter;
  private listEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly ctx: WebSourcesSectionContext,
  ) {
    super(app);
    this.writer = new WebSourceActivationWriter({
      getSettings: () => ctx.getSettings(),
      saveSettings: () => ctx.saveSettings(),
      onError: (error) => {
        new Notice(toUserMessage(error));
      },
    });
  }

  onOpen(): void {
    const { t } = this.ctx;
    const { contentEl } = this;
    this.modalEl.setAttr("dir", this.ctx.getDirection?.() ?? "ltr");
    this.modalEl.addClass("attest-profile-modal-host");
    contentEl.empty();
    contentEl.addClass("attest-profile-modal");
    contentEl.addClass("attest-websources-manager");
    contentEl.createEl("h2", { text: t("settings.webSources.managerTitle") });
    contentEl.createEl("p", {
      cls: "attest-websources-manager__desc",
      text: t("settings.webSources.desc"),
    });
    this.listEl = contentEl.createDiv();
    this.renderRows();
  }

  onClose(): void {
    this.listEl = null;
    this.contentEl.empty();
    this.ctx.requestRedisplay();
  }

  private renderRows(): void {
    const { listEl } = this;
    if (!listEl) return;
    const { t } = this.ctx;
    listEl.empty();
    const settings = this.ctx.getSettings();
    for (const category of categoriesInCatalogOrder()) {
      const descriptors = WEB_SOURCE_CATALOG.filter((entry) => entry.category === category);
      const enabled = descriptors.filter((entry) =>
        isWebSourceActive(getWebSourceProfile(settings, entry.id)),
      ).length;
      renderGroupHeader(listEl, {
        title: t("settings.webSources.categoryCount", {
          category: t(CATEGORY_MESSAGE_KEYS[category]),
          enabled,
          total: descriptors.length,
        }),
      });
      for (const descriptor of descriptors) this.renderSource(listEl, descriptor);
    }
  }

  private renderSource(host: HTMLElement, descriptor: WebSourceDescriptor): void {
    const { t } = this.ctx;
    const profile = getWebSourceProfile(this.ctx.getSettings(), descriptor.id);
    const configured = areCredentialsComplete(descriptor, profile.credentials);
    const issue = profile.activation === "off" ? undefined : this.ctx.getSourceIssue(descriptor.id);
    const menu: RowMenuItem[] = [];
    if (configured && descriptor.credentials.length > 0) {
      menu.push({
        title: t("settings.webSources.configureAction"),
        icon: "settings",
        onClick: () => this.openConfigModal(descriptor),
      });
    }
    if (issue) {
      menu.push({
        title: t("settings.webSources.resetIssue"),
        icon: "rotate-ccw",
        onClick: () => {
          this.ctx.resetSourceIssue(descriptor.id);
          this.renderRows();
        },
      });
    }

    renderSettingRow(host, {
      t,
      id: `web-source:${descriptor.id}`,
      name: descriptor.label,
      status: webSourceRowStatus(t, { descriptor, profile, issue }),
      menu,
      moreLabel: t("settings.webSources.configure", { source: descriptor.label }),
      control: (setting) => {
        if (!configured) {
          setting.addButton((button) =>
            button
              .setButtonText(t("settings.webSources.setUp"))
              .setTooltip(t("settings.webSources.setUpAria", { source: descriptor.label }))
              .onClick(() => this.openConfigModal(descriptor)),
          );
          return;
        }
        setting.addDropdown((dropdown) => {
          for (const activation of Object.keys(ACTIVATION_SHORT_KEYS) as WebSourceActivation[]) {
            dropdown.addOption(activation, t(ACTIVATION_SHORT_KEYS[activation]));
          }
          dropdown.setValue(profile.activation).onChange((value) => {
            if (!isWebSourceActivation(value)) return;
            void this.writer.set(descriptor.id, value).then(() => this.renderRows());
          });
          dropdown.selectEl.title = t(ACTIVATION_LONG_KEYS[profile.activation]);
        });
      },
    });
  }

  private openConfigModal(descriptor: WebSourceDescriptor): void {
    new WebSourceModal(this.app, {
      t: this.ctx.t,
      getDirection: this.ctx.getDirection,
      descriptor,
      profile: getWebSourceProfile(this.ctx.getSettings(), descriptor.id),
      onSave: async (updated) => {
        upsertWebSourceProfile(this.ctx.getSettings(), updated);
        this.ctx.resetSourceIssue(descriptor.id);
        await this.ctx.saveSettings();
        this.renderRows();
      },
    }).open();
  }
}

function categoriesInCatalogOrder(): WebSourceCategory[] {
  const seen: WebSourceCategory[] = [];
  for (const descriptor of WEB_SOURCE_CATALOG) {
    if (!seen.includes(descriptor.category)) seen.push(descriptor.category);
  }
  return seen;
}
