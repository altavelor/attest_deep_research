import type { Translate } from "@adapters/i18n";
import type { EnrichmentProfileState, IndexingState } from "@adapters/indexing";
import {
  getWebSourceProfile,
  type AttestSettings,
  type CapabilityVerificationState,
  type ChatModelProfile,
} from "@adapters/settings";
import type { WebSourceIssue } from "@application/web";
import { WEB_SOURCE_CATALOG } from "@core/web";

import { indexRowStatus, relativeTimeText } from "./indexRowStatus";
import {
  chatModelRowStatus,
  embeddingRowStatus,
  serverRowStatus,
  type RowStatus,
} from "./rowStatus";
import { webSourceRowStatus } from "./webSourceStatus";

export type HealthAction =
  { kind: "test-model"; profileId: string } | { kind: "reveal"; rowId: string };

export interface HealthIssue {
  id: string;
  kind: "warn" | "error";
  title: string;
  detail: string;
  actionLabel: string;
  action: HealthAction;
}

export interface SettingsHealth {
  headline: RowStatus;
  counts: string;
  issues: HealthIssue[];
}

export interface SettingsHealthInput {
  settings: AttestSettings;
  capabilityOf: (profile: ChatModelProfile) => CapabilityVerificationState;
  indexStateOf: (profileId: string) => {
    indexing: IndexingState;
    enrichment: EnrichmentProfileState;
  };
  getSourceIssue: (sourceId: string) => WebSourceIssue | undefined;
  locale: string;
  nowMs: number;
}

function problemOf(status: RowStatus): "warn" | "error" | undefined {
  return status.kind === "warn" || status.kind === "error" ? status.kind : undefined;
}

function collectIssues(t: Translate, input: SettingsHealthInput): HealthIssue[] {
  const { settings } = input;
  const fix = t("settings.health.action.fix");
  const issues: HealthIssue[] = [];
  const reveal = (id: string, title: string, status: RowStatus, rowId: string) => {
    const kind = problemOf(status);
    if (kind) {
      issues.push({
        id,
        kind,
        title,
        detail: status.title ?? status.text,
        actionLabel: fix,
        action: { kind: "reveal", rowId },
      });
    }
  };
  const serverName = (id: string) =>
    settings.serverProfiles.find((server) => server.id === id)?.name;

  if (settings.serverProfiles.length > 0 && settings.chatModelProfiles.length === 0) {
    issues.push({
      id: "no-chat-model",
      kind: "warn",
      title: t("settings.health.noChatModel"),
      detail: t("settings.tab.gateHint"),
      actionLabel: fix,
      action: { kind: "reveal", rowId: "models" },
    });
  }
  for (const profile of settings.serverProfiles) {
    reveal(
      `server:${profile.id}`,
      profile.name,
      serverRowStatus(t, profile, undefined),
      `server:${profile.id}`,
    );
  }
  for (const profile of settings.chatModelProfiles) {
    const capability = input.capabilityOf(profile);
    const status = chatModelRowStatus(t, {
      profile,
      serverName: serverName(profile.serverProfileId),
      capability,
    });
    const kind = problemOf(status);
    if (kind && !profile.isSuspended) {
      issues.push({
        id: `chat:${profile.id}`,
        kind,
        title: profile.name,
        detail: status.title ?? status.text,
        actionLabel: t("settings.health.action.test"),
        action: { kind: "test-model", profileId: profile.id },
      });
    } else {
      reveal(`chat:${profile.id}`, profile.name, status, `chat:${profile.id}`);
    }
  }
  for (const profile of settings.embeddingModelProfiles) {
    const status = embeddingRowStatus(t, {
      profile,
      serverName: serverName(profile.serverProfileId),
    });
    reveal(`embedding:${profile.id}`, profile.name, status, `embedding:${profile.id}`);
  }
  for (const profile of settings.indexProfiles) {
    const status = indexRowStatus(t, {
      profile,
      ...input.indexStateOf(profile.id),
      locale: input.locale,
      nowMs: input.nowMs,
    });
    if (status.kind === "warn")
      reveal(
        `index:${profile.id}`,
        profile.name,
        { ...status, title: undefined },
        `index:${profile.id}`,
      );
  }
  for (const descriptor of WEB_SOURCE_CATALOG) {
    const status = webSourceRowStatus(t, {
      descriptor,
      profile: getWebSourceProfile(settings, descriptor.id),
      issue: input.getSourceIssue(descriptor.id),
    });
    reveal(`source:${descriptor.id}`, descriptor.label, status, "web-sources");
  }
  return [
    ...issues.filter((issue) => issue.kind === "error"),
    ...issues.filter((issue) => issue.kind === "warn"),
  ];
}

function countsText(t: Translate, input: SettingsHealthInput): string {
  const { settings } = input;
  const parts = [
    t("settings.health.count.servers", { count: settings.serverProfiles.length }),
    t("settings.health.count.chat", { count: settings.chatModelProfiles.length }),
    t("settings.health.count.embedding", { count: settings.embeddingModelProfiles.length }),
    t("settings.health.count.indexes", { count: settings.indexProfiles.length }),
  ];
  const newest = settings.indexProfiles
    .map((profile) => profile.lastIndexedAt)
    .filter((iso): iso is string => iso !== undefined && Number.isFinite(Date.parse(iso)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const when = relativeTimeText(input.locale, input.nowMs, newest);
  if (when !== undefined) parts.push(t("settings.health.lastIndexed", { when }));
  return parts.join(" · ");
}

/** Collects every setup problem from the same resolvers the settings rows use, so a row and its summary line agree. */
export function settingsHealth(t: Translate, input: SettingsHealthInput): SettingsHealth {
  const issues = collectIssues(t, input);
  const kind = issues.some((issue) => issue.kind === "error")
    ? "error"
    : issues.length > 0
      ? "warn"
      : "ok";
  return {
    headline: {
      kind,
      text:
        issues.length > 0
          ? t("settings.health.attention", { count: issues.length })
          : t("settings.health.ok"),
    },
    counts: countsText(t, input),
    issues,
  };
}
