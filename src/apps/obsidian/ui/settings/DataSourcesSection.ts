import type { Translate } from "@adapters/i18n";
import type { IndexProfilesSection } from "./IndexProfilesSection";
import type { WebSourcesSection } from "./WebSourcesSection";
import { renderCategoryHeading } from "./shared";

export interface DataSourcesSectionOptions {
  t: Translate;
  indexProfiles: IndexProfilesSection;
  webSources: WebSourcesSection;
}

/**
 * Renders the Data sources block: its heading, the vault indexes group, and the external sources
 * group. Each group draws its own header, so this class only orders them under one heading.
 */
export class DataSourcesSection {
  constructor(private readonly options: DataSourcesSectionOptions) {}

  render(host: HTMLElement): void {
    const { t } = this.options;
    renderCategoryHeading(host, t("settings.dataSources.heading"), t("settings.dataSources.desc"));
    this.options.indexProfiles.render(host, { heading: false });
    this.options.webSources.render(host);
  }
}
