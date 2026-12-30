import type AttestPlugin from "@apps/obsidian/main";
import type { Translate } from "@adapters/i18n";

import { renderSettingRow } from "./settingRow";
import type { SettingsCapabilityProber } from "./SettingsCapabilityProber";
import type { HealthAction, SettingsHealth, SettingsHealthInput } from "./settingsHealth";

/** Draws the headline with the counts and one row per problem, each with a button that fixes or reveals it. */
export function renderSettingsHealth(
  host: HTMLElement,
  health: SettingsHealth,
  options: { t: Translate; onAction: (action: HealthAction) => void },
): void {
  const { t, onAction } = options;
  const root = host.createDiv({ cls: "attest-settings-health" });
  const headline = root.createDiv({ cls: "attest-settings-health__headline" });
  headline.createSpan({
    cls: `attest-status-dot is-${health.headline.kind}`,
    attr: { "aria-hidden": "true" },
  });
  headline.createEl("strong", { text: health.headline.text });
  headline.createSpan({ cls: "attest-settings-health__counts", text: health.counts });

  for (const issue of health.issues) {
    renderSettingRow(root, {
      t,
      name: issue.title,
      status: { kind: issue.kind, text: issue.detail },
      control: (setting) =>
        setting.addButton((button) =>
          button.setButtonText(issue.actionLabel).onClick(() => onAction(issue.action)),
        ),
    });
  }
}

/** Reads the live settings, capability states, index states and web-source issues the summary is built from. */
export function collectHealthInput(
  plugin: AttestPlugin,
  prober: SettingsCapabilityProber,
  locale: string,
): SettingsHealthInput {
  return {
    settings: plugin.settings,
    capabilityOf: (profile) => prober.statusFor(profile),
    indexStateOf: (profileId) => ({
      indexing: plugin.indexing.getState(profileId),
      enrichment: plugin.enrichment.getState(profileId),
    }),
    getSourceIssue: (sourceId) => plugin.webSourceHealth.getIssue(sourceId),
    locale,
    nowMs: Date.now(),
  };
}

/** Runs a summary action: starts the capability test of a model, or reveals the row of a setting. */
export async function runHealthAction(
  action: HealthAction,
  context: {
    prober: SettingsCapabilityProber;
    reveal: (rowId: string) => boolean;
    t: Translate;
  },
): Promise<void> {
  if (action.kind === "test-model") {
    await context.prober.testChatProfile(action.profileId);
    return;
  }
  context.reveal(action.rowId);
}
