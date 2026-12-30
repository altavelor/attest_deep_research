import type { App } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type { AttestSettings } from "@adapters/settings";
import type { WebSourceIssue } from "@application/web";
import type { TextDirection } from "@core/i18n";

export interface WebSourcesSectionContext {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  getSettings: () => AttestSettings;
  saveSettings: () => Promise<void>;
  requestRedisplay: () => void;

  getSourceIssue: (sourceId: string) => WebSourceIssue | undefined;

  resetSourceIssue: (sourceId: string) => void;
}
