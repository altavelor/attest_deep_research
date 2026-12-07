import { SETTINGS_FIELDS } from "@core/diagnosticsSettingsTypes";
import type { SettingChange } from "../../report/chat/types";
import type {
  RunSettingsSnapshot,
  SettingsField,
  SettingsValues,
} from "@core/diagnosticsSettingsTypes";

export const SETTING_LABELS: Record<SettingsField, string> = {
  chatModelProfileId: "Model",
  indexProfileId: "Index",
  searchMode: "Search mode",
  contextMode: "Context mode",
  researchMode: "Research mode",
  researchDepth: "Research depth",
  researchDepthBinding: "Depth binding",
  researchPlanMode: "Plan mode",
  thinkingLevel: "Thinking level",
};

const COMMON_FIELDS: readonly SettingsField[] = [
  "chatModelProfileId",
  "indexProfileId",
  "searchMode",
  "contextMode",
  "researchMode",
];
const DEEP_RESEARCH_FIELDS: readonly SettingsField[] = [
  "researchDepth",
  "researchDepthBinding",
  "researchPlanMode",
];

/** Lists the labelled settings a run started with, leaving out the thinking level for other modes and the research fields outside Deep Research. */
export function runSettingsRows(settings: RunSettingsSnapshot): [string, string][] {
  const fields: SettingsField[] = [...COMMON_FIELDS];
  if (settings.runMode === "thinking") fields.push("thinkingLevel");
  if (settings.runMode === "deep-research") fields.push(...DEEP_RESEARCH_FIELDS);
  return [["Run mode", settings.runMode], ...labelledRows(settings, fields)];
}

/** Lists every recorded value of a settings baseline under its label, in the order of the settings fields. */
export function baselineRows(values: SettingsValues): [string, string][] {
  return labelledRows(values, SETTINGS_FIELDS);
}

function labelledRows(
  values: SettingsValues,
  fields: readonly SettingsField[],
): [string, string][] {
  const rows: [string, string][] = [];
  for (const field of fields) {
    const value = values[field];
    if (value !== undefined) rows.push([SETTING_LABELS[field], value]);
  }
  return rows;
}

const UNSET = "(not set)";

/** Words one setting change as `Label: from → to`, naming a missing value as not set. */
export function settingChangeText({ field, from, to }: SettingChange): string {
  return `${SETTING_LABELS[field] ?? field}: ${from ?? UNSET} → ${to ?? UNSET}`;
}
