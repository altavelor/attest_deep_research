import type { AttestSettings, EmbeddingModelProfile } from "../types";

export type WebIndexModelIssue =
  "missing" | "no-server" | "suspended" | "no-model" | "no-embeddings";

export type WebIndexModelChoice =
  | { profile: EmbeddingModelProfile; issue?: undefined }
  | { profile?: undefined; issue: WebIndexModelIssue; reason?: string };

/** Resolves the embedding model profile chosen for the web index, or says why it cannot be used. */
export function resolveWebIndexModel(settings: AttestSettings): WebIndexModelChoice {
  const profile = settings.embeddingModelProfiles.find(
    ({ id }) => id === settings.webIndex.embeddingModelProfileId,
  );
  if (!profile) return { issue: "missing" };
  const server = settings.serverProfiles.find(({ id }) => id === profile.serverProfileId);
  if (!server) return { issue: "no-server" };
  if (profile.isSuspended || server.isSuspended) {
    return { issue: "suspended", reason: profile.suspendedReason ?? server.suspendedReason };
  }
  if (!profile.modelName.trim()) return { issue: "no-model" };
  if (profile.capabilities?.embeddings === false) return { issue: "no-embeddings" };
  return { profile };
}
