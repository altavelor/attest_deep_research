import type { MessageKey, Translate } from "@adapters/i18n";
import { getWebSourceProfile, type AttestSettings } from "@adapters/settings";
import type { WebSourceIssue } from "@application/web";
import {
  areCredentialsComplete,
  isWebSourceActive,
  WEB_SOURCE_CATALOG,
  type WebSourceDescriptor,
  type WebSourceProfile,
} from "@core/web";
import type { RowStatus } from "./rowStatus";

export const ISSUE_MESSAGE_KEYS: Record<WebSourceIssue["reason"], MessageKey> = {
  unauthorized: "settings.webSources.issue.unauthorized",
  "rate-limited": "settings.webSources.issue.rateLimited",
  "payment-required": "settings.webSources.issue.paymentRequired",
};

const SUMMARY_NAME_LIMIT = 6;

/** The status line of one source row: setup needed, a runtime problem, or its configured state. */
export function webSourceRowStatus(
  t: Translate,
  input: {
    descriptor: WebSourceDescriptor;
    profile: WebSourceProfile;
    issue: WebSourceIssue | undefined;
  },
): RowStatus {
  const { descriptor, profile, issue } = input;
  const parts = [descriptor.freeTierNote];
  if (!areCredentialsComplete(descriptor, profile.credentials)) {
    const required = descriptor.credentials.filter((field) => field.optional !== true);
    parts.push(
      t("settings.webSources.meta.required", {
        fields: required.map((field) => field.label).join(", "),
      }),
    );
    return { kind: "off", text: parts.join(" · ") };
  }

  const active = isWebSourceActive(profile);
  if (active && issue) {
    return {
      kind: issue.reason === "unauthorized" ? "error" : "warn",
      text: t(ISSUE_MESSAGE_KEYS[issue.reason]),
    };
  }
  if (descriptor.credentials.length > 0) parts.push(t("settings.webSources.meta.configured"));
  return { kind: active ? "ok" : "off", text: parts.join(" · ") };
}

/** The one-line summary of every enabled source: counts, the first names, and the worst issue. */
export function webSourcesSummary(
  t: Translate,
  input: {
    settings: AttestSettings;
    getIssue: (sourceId: string) => WebSourceIssue | undefined;
  },
): { status: RowStatus; enabled: number; total: number } {
  const { settings, getIssue } = input;
  const enabled = WEB_SOURCE_CATALOG.filter((descriptor) =>
    isWebSourceActive(getWebSourceProfile(settings, descriptor.id)),
  );
  const total = WEB_SOURCE_CATALOG.length;
  if (enabled.length === 0) {
    return {
      status: { kind: "off", text: t("settings.webSources.noneEnabled") },
      enabled: 0,
      total,
    };
  }

  const issues = enabled.flatMap((descriptor) => getIssue(descriptor.id) ?? []);
  const kind = issues.some((issue) => issue.reason === "unauthorized")
    ? "error"
    : issues.length > 0
      ? "warn"
      : "ok";
  const names = enabled.slice(0, SUMMARY_NAME_LIMIT).map((descriptor) => descriptor.label);
  const hidden = enabled.length - names.length;
  const text = names.join(", ");
  return {
    status: {
      kind,
      text:
        hidden > 0 ? `${text} ${t("settings.webSources.summaryMore", { count: hidden })}` : text,
    },
    enabled: enabled.length,
    total,
  };
}
