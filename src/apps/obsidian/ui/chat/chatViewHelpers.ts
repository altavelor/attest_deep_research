import { ResearchAnswer } from "@core/answer";
import { ResearchMode, ResearchSearchMode } from "@core/research";
import {
  readResearchDepthSettings,
  readThinkingLevel,
  type SavedChatSettings,
} from "@core/chat/savedChat";
import { pruneMcpServerOverrides, type McpServerProfile } from "@core/mcp";
import { parsePositiveInteger } from "@shared";
import { ChatModelSelectOption, IndexProfileSelectOption } from "./ChatComposer";

export interface ChatSettingsServices {
  getChatModelProfiles(): ChatModelSelectOption[];
  getDefaultChatModelProfileId(): string;
  getIndexProfiles(): IndexProfileSelectOption[];
  getDefaultIndexProfileId(): string;
  getDefaultSearchMode(): ResearchSearchMode;
  getDefaultResearchMode(): ResearchMode;
  getMcpServers(): McpServerProfile[];
}

export function stripContextDiagnostics(answer: ResearchAnswer | null): ResearchAnswer | null {
  if (!answer?.contextDiagnostics) {
    return answer;
  }

  const { contextDiagnostics: _contextDiagnostics, ...rest } = answer;
  return rest;
}

export function readPositiveInteger(value: string | undefined, fallback: number): number {
  return parsePositiveInteger(value) ?? fallback;
}

export function readOptionalNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  const parsed = Number.parseFloat(value.replace(",", "."));

  return Number.isFinite(parsed) ? parsed : undefined;
}

export function resolveAvailableChatModelProfileId(
  profiles: ChatModelSelectOption[],
  requestedId: string | undefined,
  fallbackId: string,
): string {
  if (
    requestedId &&
    profiles.some((profile) => profile.id === requestedId && !profile.isSuspended)
  ) {
    return requestedId;
  }

  if (fallbackId && profiles.some((profile) => profile.id === fallbackId && !profile.isSuspended)) {
    return fallbackId;
  }

  return profiles.find((profile) => !profile.isSuspended)?.id ?? "";
}

export function resolveAvailableIndexProfileId(
  profiles: IndexProfileSelectOption[],
  requestedId: string | undefined,
  fallbackId: string,
): string {
  if (
    requestedId &&
    profiles.some(
      (profile) => profile.id === requestedId && !profile.isSuspended && profile.isIndexed,
    )
  ) {
    return requestedId;
  }

  if (
    fallbackId &&
    profiles.some(
      (profile) => profile.id === fallbackId && !profile.isSuspended && profile.isIndexed,
    )
  ) {
    return fallbackId;
  }

  return profiles.find((profile) => !profile.isSuspended && profile.isIndexed)?.id ?? "";
}

export function chatModelProfileLabel(
  profiles: ChatModelSelectOption[],
  profileId: string | undefined,
): string {
  return profiles.find((profile) => profile.id === profileId)?.name ?? "";
}

export function normalizeExtensionFilter(value: string): string | undefined {
  const normalized = value.trim().replace(/^\./, "").toLowerCase();

  return normalized || undefined;
}

export function createDefaultChatSettings(services: ChatSettingsServices): SavedChatSettings {
  const indexProfiles = services.getIndexProfiles();
  const chatModelProfiles = services.getChatModelProfiles();
  const chatModelProfileId = resolveAvailableChatModelProfileId(
    chatModelProfiles,
    services.getDefaultChatModelProfileId(),
    "",
  );
  const supportsAgentMode =
    chatModelProfiles.find((profile) => profile.id === chatModelProfileId)?.supportsAgentMode ===
    true;
  return {
    chatModelProfileId,
    indexProfileId: resolveAvailableIndexProfileId(
      indexProfiles,
      services.getDefaultIndexProfileId(),
      indexProfiles.find((profile) => !profile.isSuspended)?.id ?? "",
    ),
    searchMode: services.getDefaultSearchMode(),
    contextMode: "include",
    researchMode:
      services.getDefaultResearchMode() === "thinking" && supportsAgentMode
        ? "thinking"
        : "instant",
  };
}

export function resolveChatSettings(
  services: ChatSettingsServices,
  settings: SavedChatSettings,
): SavedChatSettings {
  const defaults = createDefaultChatSettings(services);
  const mcpServerOverrides = pruneMcpServerOverrides(
    services.getMcpServers(),
    settings.mcpServerOverrides,
  );

  return {
    chatModelProfileId: resolveAvailableChatModelProfileId(
      services.getChatModelProfiles(),
      settings.chatModelProfileId,
      defaults.chatModelProfileId,
    ),
    indexProfileId: resolveAvailableIndexProfileId(
      services.getIndexProfiles(),
      settings.indexProfileId,
      defaults.indexProfileId ?? "",
    ),
    searchMode: settings.searchMode,
    contextMode: settings.contextMode ?? defaults.contextMode,
    researchMode: availableResearchMode(settings.researchMode),
    ...readResearchDepthSettings(settings.researchDepth, settings.researchDepthBinding),
    ...(settings.researchPlanMode ? { researchPlanMode: settings.researchPlanMode } : {}),
    ...readThinkingLevel(settings.thinkingLevel),
    ...(mcpServerOverrides ? { mcpServerOverrides } : {}),
  };
}

/** Keeps a saved research mode the composer can offer, falling back to Instant. */
export function availableResearchMode(mode: ResearchMode | undefined): ResearchMode {
  return mode === "thinking" || mode === "deep-research" ? mode : "instant";
}
