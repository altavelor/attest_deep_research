import type { MessageKey, Translate } from "@adapters/i18n";
import {
  capabilityTags,
  type CapabilityVerificationState,
  type ChatModelProfile,
  type EmbeddingModelProfile,
  type ServerProfile,
} from "@adapters/settings";
import type { ApiFormat } from "@core/agent";
import { formatCapabilityStatus } from "./capabilityStatusText";

export type StatusDotKind = "ok" | "warn" | "error" | "off";

export interface RowStatus {
  kind: StatusDotKind;
  text: string;
  title?: string;
  animated?: boolean;
}

const API_FORMAT_LABELS: Record<ApiFormat, MessageKey> = {
  "openai-compatible": "settings.models.server.apiFormat.openai",
};

function endpointLabel(baseUrl: string): string {
  try {
    const { host, pathname } = new URL(baseUrl);
    return host ? `${host}${pathname.replace(/\/+$/, "")}` : baseUrl;
  } catch {
    return baseUrl;
  }
}

export function serverRowStatus(
  t: Translate,
  profile: ServerProfile,
  modelCount: number | undefined,
): RowStatus {
  if (profile.isSuspended) {
    return { kind: "warn", text: profile.suspendedReason ?? t("settings.status.suspended") };
  }

  const labels = [endpointLabel(profile.baseUrl), t(API_FORMAT_LABELS[profile.apiFormat])];
  if (typeof modelCount === "number") {
    labels.push(t("settings.models.server.status.models", { count: modelCount }));
  }
  return { kind: "ok", text: labels.join(" · ") };
}

const CHAT_STATUS_KINDS: Record<CapabilityVerificationState["tools"], StatusDotKind> = {
  testing: "off",
  verified: "ok",
  advertised: "ok",
  "not-verified": "off",
  "not-tested": "warn",
  failed: "error",
};

export function chatModelRowStatus(
  t: Translate,
  input: {
    profile: ChatModelProfile;
    serverName: string | undefined;
    capability: CapabilityVerificationState;
  },
): RowStatus {
  const { profile, serverName, capability } = input;
  if (profile.isSuspended) {
    return { kind: "warn", text: profile.suspendedReason ?? t("settings.status.suspended") };
  }

  const kind = CHAT_STATUS_KINDS[capability.tools];
  const tags = capabilityTags(profile).map((tag) => profileListTagLabel(t, tag));

  if (capability.tools === "testing" || kind === "ok") {
    if (serverName) tags.push(serverName);
    if (capability.tools === "testing") {
      tags.unshift(t("settings.models.chat.testingLabel"));
      return { kind, text: tags.join(" · "), animated: true };
    }
    return { kind, text: tags.join(" · ") };
  }

  const title = formatCapabilityStatus(t, capability);
  return { kind, text: [...tags, title].join(" · "), title };
}

export function embeddingRowStatus(
  t: Translate,
  input: { profile: EmbeddingModelProfile; serverName: string | undefined },
): RowStatus {
  const { profile, serverName } = input;
  if (profile.isSuspended) {
    return { kind: "warn", text: profile.suspendedReason ?? t("settings.status.suspended") };
  }
  return {
    kind: "ok",
    text: serverName ? `${serverName} · ${profile.modelName}` : profile.modelName,
  };
}

function profileListTagLabel(t: Translate, tag: "Agent" | "Tools" | "Vision" | "Instant"): string {
  switch (tag) {
    case "Vision":
      return t("settings.profileList.tag.vision");
    case "Agent":
      return t("settings.profileList.tag.agent");
    case "Tools":
      return t("settings.profileList.tag.tools");
    default:
      return t("settings.profileList.tag.instant");
  }
}
