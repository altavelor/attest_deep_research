import type { MessageKey, Translate } from "@adapters/i18n";
import type { ServerProfile } from "@adapters/settings";
import type { ApiFormat } from "@core/agent";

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
