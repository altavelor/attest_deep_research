import type { ResearchMode } from "./research/researchMode";

export const SETTINGS_FIELDS = [
  "chatModelProfileId",
  "indexProfileId",
  "searchMode",
  "contextMode",
  "researchMode",
  "researchDepth",
  "researchDepthBinding",
  "researchPlanMode",
  "thinkingLevel",
] as const;

export type SettingsField = (typeof SETTINGS_FIELDS)[number];

export type SettingsValues = { [K in SettingsField]?: string };

export const MAX_SETTING_VALUE_CHARS = 120;

export type RunSettingsSnapshot = SettingsValues & { runMode: ResearchMode };
