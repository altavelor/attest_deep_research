import { IndexProfile } from "@adapters/indexing";
import type { Translate } from "@adapters/i18n";
import {
  ChatModelProfile,
  EmbeddingModelProfile,
  AttestSettings,
  ServerProfile,
} from "@adapters/settings";
import {
  getActiveIndexProfile,
  resolveChatModelProfile,
  resolveEmbeddingModelProfile,
  resolveServerProfile,
} from "@adapters/settings";
import { AttestError } from "@core/errors";

function invalidSettings(message: string): AttestError {
  return new AttestError({ code: "INVALID_SETTINGS", message });
}

export function requireChatModelProfile(
  settings: AttestSettings,
  translate: Translate,
  profileId?: string,
): ChatModelProfile {
  const profile = resolveChatModelProfile(settings, profileId);
  if (!profile) {
    throw invalidSettings(translate("profile.error.chatModelMissing"));
  }
  return profile;
}

export function requireEmbeddingModelProfile(
  settings: AttestSettings,
  translate: Translate,
  profileId?: string,
): EmbeddingModelProfile {
  const profile = resolveEmbeddingModelProfile(settings, profileId);
  if (!profile) {
    throw invalidSettings(translate("profile.error.embeddingModelMissing"));
  }
  return profile;
}

export function requireServerProfile(
  settings: AttestSettings,
  translate: Translate,
  profileId: string,
): ServerProfile {
  const profile = resolveServerProfile(settings, profileId);
  if (!profile) {
    throw invalidSettings(translate("profile.error.serverUnavailable"));
  }
  return profile;
}

/** Picks the built index profile a turn reads, or undefined when none can be used. */
export function findIndexProfileForUse(
  settings: AttestSettings,
  profileId?: string,
): IndexProfile | undefined {
  const requested = profileId
    ? settings.indexProfiles.find(
        (profile) =>
          profile.id === profileId &&
          profile.isSuspended !== true &&
          Boolean(profile.lastIndexedAt),
      )
    : undefined;

  const active = getActiveIndexProfile(settings);
  if (active.isSuspended !== true && active.lastIndexedAt) {
    return requested ?? active;
  }

  return (
    requested ??
    settings.indexProfiles.find(
      (profile) => profile.isSuspended !== true && Boolean(profile.lastIndexedAt),
    )
  );
}

export function resolveIndexProfileForUse(
  settings: AttestSettings,
  translate: Translate,
  profileId?: string,
): IndexProfile {
  const profile = findIndexProfileForUse(settings, profileId);
  if (!profile) {
    throw invalidSettings(translate("profile.error.indexNotBuilt"));
  }
  return profile;
}

/** Picks the built index profile a turn may read when it can also run without one, or undefined. */
export function findOptionalIndexProfile(
  settings: AttestSettings,
  profileId?: string,
): IndexProfile | undefined {
  const indexProfiles = settings.indexProfiles.filter((profile) => {
    const embedding = resolveEmbeddingModelProfile(settings, profile.embeddingModelProfileId);
    return embedding !== undefined && resolveServerProfile(settings, embedding.serverProfileId);
  });
  return findIndexProfileForUse({ ...settings, indexProfiles }, profileId);
}

export function requireIndexProfile(
  settings: AttestSettings,
  translate: Translate,
  profileId: string,
): IndexProfile {
  const profile = settings.indexProfiles.find((candidate) => candidate.id === profileId);
  if (!profile || profile.isSuspended) {
    throw invalidSettings(translate("profile.error.indexUnavailable"));
  }
  return profile;
}

export function indexSearchEmbedderWarning(
  settings: AttestSettings,
  translate: Translate,
  indexProfileId: string,
): string | undefined {
  const indexProfile = settings.indexProfiles.find((profile) => profile.id === indexProfileId);
  if (!indexProfile) {
    return translate("profile.warning.indexNotSelected");
  }

  const embeddingProfile = settings.embeddingModelProfiles.find(
    (profile) => profile.id === indexProfile.embeddingModelProfileId,
  );
  if (!embeddingProfile) {
    return translate("profile.warning.embeddingProfileUnavailable");
  }
  if (embeddingProfile.isSuspended) {
    return translate("profile.warning.embeddingProfileSuspended");
  }
  if (embeddingProfile.capabilities?.embeddings === false) {
    return translate("profile.warning.embeddingNotSupported");
  }

  const serverProfile = resolveServerProfile(settings, embeddingProfile.serverProfileId);
  if (!serverProfile || serverProfile.isSuspended) {
    return translate("profile.warning.embeddingServerUnavailable");
  }

  return undefined;
}
