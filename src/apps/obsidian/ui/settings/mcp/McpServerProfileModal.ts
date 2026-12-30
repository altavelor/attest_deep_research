import { App, Modal, Notice, Setting } from "obsidian";

import {
  isInsecureMcpUrl,
  mcpTransportAvailable,
  readMcpServerProfiles,
  type McpServerProfile,
  type McpToolApproval,
  type McpTransport,
} from "@core/mcp";
import type { TextDirection } from "@core/i18n";
import {
  createProfileId,
  hasDuplicateProfileName,
  isValidProfileName,
  MAX_PROFILE_NAME_LENGTH,
} from "@adapters/settings";
import type { McpClientPort, McpLaunchTrustPort } from "@application/ports";
import { confirmMcpLaunch, mcpLaunchConfirmed } from "@adapters/mcp";
import type { MessageKey, Translate } from "@adapters/i18n";
import { createIconButton, renderModalActions } from "../shared";
import { McpCatalogBlock } from "./McpCatalogBlock";
import { renderMcpEntryList } from "./mcpEntryList";
import { renderMcpLaunchNotice } from "./mcpLaunchNotice";
import { renderMcpRoleFields } from "./mcpRoleFields";
import {
  applyBearerToken,
  buildProfileFromDraft,
  draftFromProfile,
  type McpProfileDraft,
} from "./mcpProfileDraft";

export interface McpServerProfileModalOptions {
  t: Translate;
  getDirection?(): TextDirection;
  desktop: boolean;
  profile?: McpServerProfile;
  profiles: McpServerProfile[];
  client?: Pick<McpClientPort, "inspect">;
  launchTrust?: McpLaunchTrustPort;
  onLaunchConfirmed?(): void;
  getStoredProfile?: () => McpServerProfile | undefined;
  now?: () => Date;
  onSave(profile: McpServerProfile): Promise<void>;
}

const APPROVAL_LABELS: Record<McpToolApproval, MessageKey> = {
  ask: "mcp.serverModal.approval.ask",
  "allow-read-only": "mcp.serverModal.approval.allowReadOnly",
  "allow-all": "mcp.serverModal.approval.allowAll",
};

/** Adds or edits one MCP server profile; a desktop-only profile opened on mobile is read-only. */
export class McpServerProfileModal extends Modal {
  private readonly draft: McpProfileDraft = draftFromProfile(this.options.profile);
  private readonly readOnly =
    this.options.profile !== undefined &&
    !mcpTransportAvailable(this.options.profile.transport.kind, this.options.desktop);
  private readonly profileId = this.options.profile?.id ?? createProfileId("mcp");
  private transportEl?: HTMLElement;
  private catalogBlock?: McpCatalogBlock;
  private saving = false;

  constructor(
    app: App,
    private readonly options: McpServerProfileModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { t } = this.options;
    this.modalEl.setAttr("dir", this.options.getDirection?.() ?? "ltr");
    this.modalEl.addClass("attest-profile-modal-host");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("attest-profile-modal");
    contentEl.createEl("h2", {
      text: this.options.profile ? t("mcp.serverModal.editTitle") : t("mcp.serverModal.addTitle"),
    });
    if (this.readOnly) {
      contentEl.createDiv({
        cls: "attest-mcp-modal__notice",
        text: t("mcp.serverModal.desktopOnlyNotice"),
      });
    }
    this.renderLaunchNotice(contentEl);

    new Setting(contentEl)
      .setName(t("mcp.serverModal.name.name"))
      .setDesc(t("mcp.serverModal.name.desc", { max: MAX_PROFILE_NAME_LENGTH }))
      .addText((text) => {
        text.inputEl.maxLength = MAX_PROFILE_NAME_LENGTH;
        text.setValue(this.draft.name).setDisabled(this.readOnly);
        text.onChange((value) => {
          this.draft.name = value;
        });
      });
    this.renderTransportChoice(contentEl);
    this.transportEl = contentEl.createDiv();
    this.renderTransport();
    renderMcpRoleFields(contentEl, { t, draft: this.draft, readOnly: this.readOnly });
    this.renderApproval(contentEl);
    this.catalogBlock?.dispose();
    this.catalogBlock = new McpCatalogBlock({
      t,
      profile: this.options.profile,
      profiles: this.options.profiles,
      readOnly: this.readOnly,
      client: this.options.client,
      now: this.now,
      buildDraft: () => this.buildProfile(),
      getStoredProfile: this.options.getStoredProfile,
    });
    this.catalogBlock.render(contentEl.createDiv());
    this.renderActions(contentEl);
  }

  onClose(): void {
    this.catalogBlock?.dispose();
    this.catalogBlock = undefined;
    this.transportEl = undefined;
    this.contentEl.empty();
  }

  private renderLaunchNotice(containerEl: HTMLElement): void {
    const { profile, launchTrust } = this.options;
    if (this.readOnly || !launchTrust || profile?.transport.kind !== "stdio") return;
    if (mcpLaunchConfirmed(launchTrust, profile)) return;
    renderMcpLaunchNotice(containerEl, {
      t: this.options.t,
      transport: profile.transport,
      onAllow: () => {
        confirmMcpLaunch(launchTrust, profile);
        this.options.onLaunchConfirmed?.();
      },
    });
  }

  private renderTransportChoice(containerEl: HTMLElement): void {
    const { t } = this.options;
    const offerStdio = this.readOnly || mcpTransportAvailable("stdio", this.options.desktop);
    new Setting(containerEl)
      .setName(t("mcp.serverModal.transport.name"))
      .setDesc(t("mcp.serverModal.transport.desc"))
      .addDropdown((dropdown) => {
        dropdown.addOption("streamable-http", t("mcp.serverModal.transport.http"));
        if (offerStdio) dropdown.addOption("stdio", t("mcp.serverModal.transport.stdio"));
        dropdown
          .setValue(this.draft.kind)
          .setDisabled(this.readOnly)
          .onChange((value) => {
            this.draft.kind = value as McpTransport["kind"];
            this.renderTransport();
            this.catalogBlock?.refreshStale();
          });
      });
  }

  private renderTransport(): void {
    const containerEl = this.transportEl;
    if (!containerEl) return;
    containerEl.empty();
    if (this.draft.kind === "streamable-http") {
      this.renderHttpFields(containerEl);
    } else {
      this.renderStdioFields(containerEl);
    }
  }

  private renderHttpFields(containerEl: HTMLElement): void {
    const { t } = this.options;
    const urlSetting = new Setting(containerEl)
      .setName(t("mcp.serverModal.url.name"))
      .setDesc(t("mcp.serverModal.url.desc"));
    const warning = urlSetting.descEl.createDiv({
      cls: "attest-mcp-modal__warning",
      text: t("mcp.serverModal.url.insecure"),
    });
    const updateWarning = () => warning.toggleClass("is-hidden", !isInsecureMcpUrl(this.draft.url));
    updateWarning();
    urlSetting.addText((text) => {
      text.inputEl.type = "text";
      text.inputEl.setAttr("inputmode", "url");
      text.setValue(this.draft.url).setDisabled(this.readOnly);
      text.onChange((value) => {
        this.draft.url = value;
        updateWarning();
        this.catalogBlock?.refreshStale();
      });
    });

    const renderHeaders = () => this.renderEntries(headersHost, "headers", renderHeaders);
    new Setting(containerEl)
      .setName(t("mcp.serverModal.token.name"))
      .setDesc(t("mcp.serverModal.token.desc"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setDisabled(this.readOnly).onChange((value) => {
          this.draft.headers = applyBearerToken(this.draft.headers, value);
          renderHeaders();
        });
      });
    this.renderEntriesHeading(
      containerEl,
      "mcp.serverModal.headers.name",
      "mcp.serverModal.headers.desc",
      "mcp.serverModal.headers.add",
      () => {
        this.draft.headers.push({ name: "", value: "", secret: false });
        renderHeaders();
      },
    );
    const headersHost = containerEl.createDiv();
    renderHeaders();
  }

  private renderStdioFields(containerEl: HTMLElement): void {
    const { t } = this.options;
    new Setting(containerEl)
      .setName(t("mcp.serverModal.command.name"))
      .setDesc(t("mcp.serverModal.command.desc"))
      .addText((text) => {
        text.setValue(this.draft.command).setDisabled(this.readOnly);
        text.onChange((value) => {
          this.draft.command = value;
          this.catalogBlock?.refreshStale();
        });
      });
    const argsSetting = new Setting(containerEl)
      .setName(t("mcp.serverModal.args.name"))
      .setDesc(t("mcp.serverModal.args.desc"));
    const args = argsSetting.controlEl.createEl("textarea", {
      cls: "attest-mcp-modal__args",
      attr: { rows: "4" },
    });
    args.value = this.draft.argsText;
    args.disabled = this.readOnly;
    args.addEventListener("input", () => {
      this.draft.argsText = args.value;
      this.catalogBlock?.refreshStale();
    });

    const renderEnv = () => this.renderEntries(envHost, "env", renderEnv);
    this.renderEntriesHeading(
      containerEl,
      "mcp.serverModal.env.name",
      "mcp.serverModal.env.desc",
      "mcp.serverModal.env.add",
      () => {
        this.draft.env.push({ name: "", value: "", secret: false });
        renderEnv();
      },
    );
    const envHost = containerEl.createDiv();
    renderEnv();
    new Setting(containerEl)
      .setName(t("mcp.serverModal.cwd.name"))
      .setDesc(t("mcp.serverModal.cwd.desc"))
      .addText((text) => {
        text.setValue(this.draft.cwd).setDisabled(this.readOnly);
        text.onChange((value) => {
          this.draft.cwd = value;
          this.catalogBlock?.refreshStale();
        });
      });
  }

  private renderEntriesHeading(
    containerEl: HTMLElement,
    name: MessageKey,
    desc: MessageKey,
    addLabel: MessageKey,
    onAdd: () => void,
  ): void {
    const { t } = this.options;
    const setting = new Setting(containerEl).setName(t(name)).setDesc(t(desc));
    if (this.readOnly) return;
    createIconButton(setting.controlEl, { icon: "plus", label: t(addLabel), onClick: onAdd });
  }

  private renderEntries(host: HTMLElement, field: "headers" | "env", rerender: () => void): void {
    host.empty();
    renderMcpEntryList(host, {
      t: this.options.t,
      entries: this.draft[field],
      readOnly: this.readOnly,
      onRemove: (index) => {
        this.draft[field].splice(index, 1);
        rerender();
      },
    });
  }

  private renderApproval(containerEl: HTMLElement): void {
    const { t } = this.options;
    new Setting(containerEl)
      .setName(t("mcp.serverModal.approval.name"))
      .setDesc(t("mcp.serverModal.approval.desc"))
      .addDropdown((dropdown) => {
        for (const [value, label] of Object.entries(APPROVAL_LABELS)) {
          dropdown.addOption(value, t(label));
        }
        dropdown
          .setValue(this.draft.toolApproval)
          .setDisabled(this.readOnly)
          .onChange((value) => {
            this.draft.toolApproval = value as McpToolApproval;
          });
      });
  }

  private renderActions(containerEl: HTMLElement): void {
    const { t } = this.options;
    if (!this.readOnly) {
      renderModalActions(containerEl, {
        t,
        onCancel: () => this.close(),
        onSave: () => void this.save(),
      });
      return;
    }
    new Setting(containerEl)
      .setClass("attest-profile-modal__actions")
      .addButton((button) =>
        button.setButtonText(t("mcp.serverModal.close")).onClick(() => this.close()),
      );
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    const error = this.validationError();
    if (error) {
      new Notice(error);
      return;
    }
    const built = this.buildProfile();
    const profile = this.catalogBlock ? this.catalogBlock.applyTo(built) : built;
    if (readMcpServerProfiles([profile]).length === 0) {
      new Notice(
        this.options.t(
          profile.transport.kind === "stdio"
            ? "mcp.serverModal.error.command"
            : "mcp.serverModal.error.url",
        ),
      );
      return;
    }
    this.saving = true;
    try {
      await this.options.onSave(profile);
    } finally {
      this.saving = false;
    }
    this.close();
  }

  private readonly now = (): Date => this.options.now?.() ?? new Date();

  private buildProfile(): McpServerProfile {
    return buildProfileFromDraft(
      this.draft,
      this.profileId,
      this.now().toISOString(),
      this.options.profile,
    );
  }

  private validationError(): string | undefined {
    const { t } = this.options;
    const name = this.draft.name.trim();
    if (!name) return t("mcp.serverModal.error.nameRequired");
    if (!isValidProfileName(name)) {
      return t("mcp.serverModal.error.nameLength", { max: MAX_PROFILE_NAME_LENGTH });
    }
    if (hasDuplicateProfileName(this.options.profiles, name, this.options.profile?.id)) {
      return t("mcp.serverModal.error.nameUnique");
    }
    return undefined;
  }
}
