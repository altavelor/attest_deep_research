import { renderGroupHeader, renderSettingRow } from "./settingRow";
import { createIconButton } from "./shared";
import { webSourcesSummary } from "./webSourceStatus";
import type { WebSourcesSectionContext } from "./webSourcesContext";
import { WebSourcesManagerModal } from "./WebSourcesManagerModal";

export type { WebSourcesSectionContext } from "./webSourcesContext";

/**
 * "External sources" summary: one row with the enabled count and names, and an arrow that
 * opens the dialog where every source is set up and switched.
 */
export class WebSourcesSection {
  constructor(private readonly ctx: WebSourcesSectionContext) {}

  render(host: HTMLElement): void {
    const { t } = this.ctx;
    const summary = webSourcesSummary(t, {
      settings: this.ctx.getSettings(),
      getIssue: this.ctx.getSourceIssue,
    });
    renderGroupHeader(host, { title: t("settings.webSources.heading") });
    const { rowEl } = renderSettingRow(host, {
      t,
      id: "web-sources",
      name: t("settings.webSources.count", { enabled: summary.enabled, total: summary.total }),
      status: summary.status,
      control: (setting) =>
        createIconButton(setting.controlEl, {
          icon: "arrow-left",
          label: t("settings.webSources.manage"),
          onClick: () => new WebSourcesManagerModal(this.ctx.app, this.ctx).open(),
        }),
    });
    rowEl.title = t("settings.webSources.desc");
  }
}
