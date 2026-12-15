import type { AttestSettings, ChatModelProfile, ServerProfile } from "../types";

export type PageReaderModelIssue = "missing" | "no-server" | "suspended" | "no-model";

export type PageReaderModelChoice =
  | { profile?: undefined; issue?: undefined }
  | { profile: ChatModelProfile; server: ServerProfile; issue?: undefined }
  | { profile?: undefined; issue: PageReaderModelIssue; reason?: string };

/**
 * Resolves the chat model profile chosen to read pages, or says why it cannot be used. Nothing
 * chosen resolves to no profile and no issue, which means the model of the run.
 */
export function resolvePageReaderModel(settings: AttestSettings): PageReaderModelChoice {
  const id = settings.pageReaderModelProfileId;
  if (!id) return {};
  const profile = settings.chatModelProfiles.find((candidate) => candidate.id === id);
  if (!profile) return { issue: "missing" };
  const server = settings.serverProfiles.find(
    ({ id: serverId }) => serverId === profile.serverProfileId,
  );
  if (!server) return { issue: "no-server" };
  if (profile.isSuspended || server.isSuspended) {
    return { issue: "suspended", reason: profile.suspendedReason ?? server.suspendedReason };
  }
  if (!profile.modelName.trim() || profile.capabilities?.chat === false) {
    return { issue: "no-model" };
  }
  return { profile, server };
}
