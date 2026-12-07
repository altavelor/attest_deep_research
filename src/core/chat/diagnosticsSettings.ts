import {
  MAX_SETTING_VALUE_CHARS,
  type RunSettingsSnapshot,
  type SettingsValues,
} from "@core/diagnosticsSettingsTypes";
import { DEFAULT_RESEARCH_PRESET } from "@core/research/deepResearch/limits";
import type { ResearchMode } from "@core/research/researchMode";
import type { SavedChatSettings } from "./savedChat";

/** Resolves the chat settings to short strings with the defaults a run would use, so an unset value and its default read the same. */
export function settingsValues(settings: SavedChatSettings): SettingsValues {
  const { researchDepthBinding, researchPlanMode, indexProfileId } = settings;
  const values: SettingsValues = {
    chatModelProfileId: settings.chatModelProfileId,
    ...(indexProfileId !== undefined ? { indexProfileId } : {}),
    searchMode: settings.searchMode,
    contextMode: settings.contextMode ?? "include",
    researchMode: settings.researchMode ?? "instant",
    researchDepth: settings.researchDepth ?? DEFAULT_RESEARCH_PRESET,
    ...(researchDepthBinding
      ? {
          researchDepthBinding: `${researchDepthBinding.researchId}:${researchDepthBinding.preset}`,
        }
      : {}),
    ...(researchPlanMode
      ? { researchPlanMode: `${researchPlanMode.researchId}:${researchPlanMode.mode}` }
      : {}),
    thinkingLevel: settings.thinkingLevel ?? DEFAULT_RESEARCH_PRESET,
  };
  const entries = Object.entries(values).map(([key, value]) => [
    key,
    value.slice(0, MAX_SETTING_VALUE_CHARS),
  ]);
  return Object.fromEntries(entries) as SettingsValues;
}

/** Returns the resolved settings together with the mode the run actually started in. */
export function runSettingsSnapshot(
  settings: SavedChatSettings,
  runMode: ResearchMode,
): RunSettingsSnapshot {
  return { ...settingsValues(settings), runMode };
}
