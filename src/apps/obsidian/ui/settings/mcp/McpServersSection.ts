import { App } from "obsidian";

import {
  applyMcpCheck,
  mcpCatalogItemsChanged,
  buildMcpOffer,
  MCP_MAX_OFFERED_TOOLS,
  mcpTransportAvailable,
  type McpServerProfile,
} from "@core/mcp";
import type { McpClientPort, McpLaunchTrustPort } from "@application/ports";
import { confirmMcpLaunch, mcpLaunchConfirmed } from "@adapters/mcp";
import type { McpCatalogService } from "@application/use-cases/mcp";
import type { TextDirection } from "@core/i18n";
import type { AttestSettings } from "@adapters/settings";
import type { Translate } from "@adapters/i18n";
import { renderGroupHeader, renderSettingRow } from "../settingRow";
import { createIconButton, renderCategoryHeading } from "../shared";
import type { RowStatus } from "../rowStatus";
import { McpDeleteConfirmModal } from "./McpDeleteConfirmModal";
import { mcpErrorText } from "@apps/obsidian/ui/shared/mcpErrorText";
import { mcpAccessSummary } from "./mcpCatalogText";
import { mcpRoleLabelKey } from "./mcpRoleFields";
import { McpServerProfileModal } from "./McpServerProfileModal";

export interface McpServersSectionOptions {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  settings: AttestSettings;
  desktop: boolean;
  checks: Pick<McpCatalogService, "check" | "isChecking">;
  client?: Pick<McpClientPort, "inspect" | "release">;
  approvals?: { forgetServer(serverId: string): void };
  launchTrust?: McpLaunchTrustPort;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;
}

/** Renders the MCP server list with its default state dot, edit and confirmed delete actions. */
export class McpServersSection {
  constructor(private readonly options: McpServersSectionOptions) {}

  render(containerEl: HTMLElement): void {
    const { t, settings } = this.options;
    renderCategoryHeading(containerEl, t("mcp.settings.heading"), t("mcp.settings.desc"));
    const listEl = containerEl.createDiv();
    renderGroupHeader(listEl, {
      title: t("mcp.settings.list.title"),
      action: { label: t("mcp.serverModal.addTitle"), onClick: () => this.openModal() },
    });
    renderHint(listEl, t("mcp.settings.list.hint"));
    this.renderLimitWarning(listEl);
    for (const profile of settings.mcpServers) {
      this.renderRow(listEl, profile);
    }
  }

  private renderRow(listEl: HTMLElement, profile: McpServerProfile): void {
    const { t } = this.options;
    renderSettingRow(listEl, {
      t,
      id: `mcp:${profile.id}`,
      name: profile.name,
      badge: {
        label: [
          t(
            profile.transport.kind === "stdio" ? "mcp.settings.tag.stdio" : "mcp.settings.tag.http",
          ),
          t(mcpRoleLabelKey(profile.role)),
        ].join(" · "),
      },
      status: this.statusFor(profile),
      control: (setting) => {
        const enabled = profile.enabledByDefault;
        const label = t(enabled ? "mcp.settings.toggle.on" : "mcp.settings.toggle.off", {
          name: profile.name,
        });
        const lamp = setting.controlEl.createEl("button", {
          cls: `attest-settings-websource-lamp is-${enabled ? "on" : "off"}`,
          attr: { type: "button", "aria-label": label, title: label },
        });
        lamp.addEventListener("click", () => {
          this.replace({ ...profile, enabledByDefault: !enabled, updatedAt: now() });
          void this.saveAndRedisplay();
        });
        createIconButton(setting.controlEl, {
          icon: "flask-conical",
          label: t("mcp.settings.check"),
          disabled: this.options.checks.isChecking(profile.id) || !this.launchConfirmed(profile),
          onClick: () => void this.check(profile),
        });
        createIconButton(setting.controlEl, {
          icon: "trash",
          label: t("mcp.settings.deleteTooltip"),
          onClick: () => this.confirmDelete(profile),
        });
      },
      editLabel: t("mcp.serverModal.editTitle"),
      onEdit: () => this.openModal(profile),
    });
  }

  private confirmDelete(profile: McpServerProfile): void {
    const { t } = this.options;
    new McpDeleteConfirmModal(this.options.app, {
      t,
      getDirection: this.options.getDirection,
      name: profile.name,
      onConfirm: async () => {
        const { settings } = this.options;
        settings.mcpServers = settings.mcpServers.filter(
          (candidate) => candidate.id !== profile.id,
        );
        this.forgetSessions(profile.id);
        this.options.launchTrust?.forget(profile.id);
        await this.saveAndRedisplay();
      },
    }).open();
  }

  private renderLimitWarning(containerEl: HTMLElement): void {
    const servers = this.options.settings.mcpServers.map((profile) => ({
      profile,
      enabled: profile.enabledByDefault,
      overridden: false,
    }));
    const offer = buildMcpOffer(servers, {
      desktop: this.options.desktop,
      launchAllowed: (profile) => this.launchConfirmed(profile),
    });
    if (offer.omitted === 0) return;
    renderHint(
      containerEl,
      this.options.t("mcp.limitWarning", {
        count: offer.tools.length + offer.omitted,
        limit: MCP_MAX_OFFERED_TOOLS,
      }),
    );
  }

  private launchConfirmed(profile: McpServerProfile): boolean {
    return mcpLaunchConfirmed(this.options.launchTrust, profile);
  }

  /** Tells whether saving counts as allowing the launch: only for a new profile or one already allowed on this device, never for a stored command that still waits for its confirmation. */
  private savesLaunchConsent(
    stored: McpServerProfile | undefined,
    saved: McpServerProfile,
  ): boolean {
    if (!stored || this.launchConfirmed(stored)) return true;
    return stored.transport.kind !== "stdio" || saved.transport.kind !== "stdio";
  }

  private forgetSessions(serverId: string): void {
    this.options.approvals?.forgetServer(serverId);
    void this.options.client?.release(serverId);
  }

  private statusFor(profile: McpServerProfile): RowStatus {
    const label = this.statusLabel(profile);
    const kind =
      (profile.lastCheckError || !this.launchConfirmed(profile)) &&
      !this.options.checks.isChecking(profile.id)
        ? "error"
        : "off";
    return { kind, text: label };
  }

  private statusLabel(profile: McpServerProfile): string {
    const { t, checks, desktop } = this.options;
    if (checks.isChecking(profile.id)) return t("mcp.settings.status.checking");
    if (!mcpTransportAvailable(profile.transport.kind, desktop)) {
      return t("mcp.settings.status.desktopOnly");
    }
    if (!this.launchConfirmed(profile)) return t("mcp.settings.status.launchUnconfirmed");
    if (profile.lastCheckError) {
      return t("mcp.settings.status.error", {
        message: mcpErrorText(t, profile.lastCheckError.code),
      });
    }
    const catalog = profile.catalog;
    if (!catalog) return t("mcp.settings.status.unchecked");
    if (!profile.enabledByDefault) {
      return t("mcp.settings.status.disabled", { count: catalog.tools.length });
    }
    const summary = mcpAccessSummary(t, profile);
    return profile.catalogStale ? `${t("mcp.settings.status.stale")} · ${summary}` : summary;
  }

  private async check(profile: McpServerProfile): Promise<void> {
    const checkedTransport = JSON.stringify(profile.transport);
    let outcome;
    try {
      outcome = await this.options.checks.check(profile);
    } catch {
      this.options.requestRedisplay();
      return;
    }
    const current = this.options.settings.mcpServers.find(
      (candidate) => candidate.id === profile.id,
    );
    if (!current || JSON.stringify(current.transport) !== checkedTransport) {
      this.options.requestRedisplay();
      return;
    }
    if (outcome.ok && mcpCatalogItemsChanged(current.catalog, outcome.catalog)) {
      this.options.approvals?.forgetServer(profile.id);
    }
    this.replace(applyMcpCheck(current, outcome));
    await this.saveAndRedisplay();
  }

  private openModal(profile?: McpServerProfile): void {
    const { settings } = this.options;
    new McpServerProfileModal(this.options.app, {
      t: this.options.t,
      getDirection: this.options.getDirection,
      desktop: this.options.desktop,
      profile,
      profiles: settings.mcpServers,
      client: this.options.client,
      ...(this.options.launchTrust ? { launchTrust: this.options.launchTrust } : {}),
      onLaunchConfirmed: () => this.options.requestRedisplay(),
      getStoredProfile: () => settings.mcpServers.find((candidate) => candidate.id === profile?.id),
      onSave: async (saved) => {
        if (this.options.launchTrust && this.savesLaunchConsent(profile, saved)) {
          confirmMcpLaunch(this.options.launchTrust, saved);
        }
        if (profile) {
          if (JSON.stringify(profile.transport) !== JSON.stringify(saved.transport)) {
            this.forgetSessions(profile.id);
          } else if (saved.catalog && mcpCatalogItemsChanged(profile.catalog, saved.catalog)) {
            this.options.approvals?.forgetServer(profile.id);
          }
          this.replace(saved);
        } else {
          settings.mcpServers = [...settings.mcpServers, saved];
        }
        await this.saveAndRedisplay();
      },
    }).open();
  }

  private replace(updated: McpServerProfile): void {
    const { settings } = this.options;
    settings.mcpServers = settings.mcpServers.map((candidate) =>
      candidate.id === updated.id ? updated : candidate,
    );
  }

  private async saveAndRedisplay(): Promise<void> {
    await this.options.saveSettings();
    this.options.requestRedisplay();
  }
}

function renderHint(containerEl: HTMLElement, text: string): void {
  containerEl.createDiv({ cls: "attest-mcp-settings__hint", text });
}

function now(): string {
  return new Date().toISOString();
}
