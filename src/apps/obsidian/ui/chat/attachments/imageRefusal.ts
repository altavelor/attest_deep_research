import type { Translate } from "@adapters/i18n";
import type { ResearchMode } from "@core/research";

/** Why a model in a research mode cannot take pictures, or null when it can. */
export function imageRefusal(
  profiles: ReadonlyArray<{ id: string; supportsImages?: boolean }>,
  model: string,
  mode: ResearchMode | undefined,
  t: Translate,
): string | null {
  if (mode === "deep-research") return t("chat.attachments.deepResearch");
  const profile = profiles.find((entry) => entry.id === model);
  return profile?.supportsImages === true ? null : t("chat.attachments.needVision");
}
