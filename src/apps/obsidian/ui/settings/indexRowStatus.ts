import type { Translate } from "@adapters/i18n";
import {
  formatIndexSize,
  type EnrichmentProfileState,
  type IndexingState,
  type IndexProfile,
} from "@adapters/indexing";

import {
  formatEnrichmentProgressCounters,
  formatIndexProgressCounters,
  resolveIndexProfileColumnStatus,
  resolveIndexStatusBadge,
  type EnrichmentPendingAction,
  type IndexPendingAction,
} from "./indexProfileStatus";
import type { RowStatus } from "./rowStatus";
import { formatEnrichmentStatus } from "./shared";

export function indexRowStatus(
  t: Translate,
  input: {
    profile: IndexProfile;
    indexing: IndexingState;
    enrichment: EnrichmentProfileState;
    pendingIndexAction?: IndexPendingAction;
    pendingEnrichmentAction?: EnrichmentPendingAction;
    locale: string;
    nowMs: number;
  },
): RowStatus {
  const { profile, indexing, enrichment, locale, nowMs } = input;
  const column = resolveIndexProfileColumnStatus({ t, ...input });
  if (column && column.kind !== "is-finished") {
    const isEnrichment = column.kind === "is-enriching" || column.kind === "is-stopping";
    const progress = isEnrichment
      ? formatEnrichmentProgressCounters(t, enrichment)
      : formatIndexProgressCounters(t, indexing);
    return {
      kind: column.kind === "is-indexing" || column.kind === "is-enriching" ? "ok" : "off",
      text: column.label + progress,
      title: column.tooltip,
      animated: column.animated,
    };
  }

  const wholeVault = profile.mode === "wholeVault";
  const bits = [
    t("settings.indexProfiles.meta", {
      mode: t(
        wholeVault
          ? "settings.indexProfiles.mode.wholeVault"
          : "settings.indexProfiles.mode.selected",
      ),
      paths: wholeVault ? profile.excludeGlobs.length : profile.includeFolders.length,
    }),
    t("settings.indexProfiles.size", {
      size: formatIndexSize(indexing.indexSizeBytes ?? profile.indexSizeBytes ?? 0),
      files: indexing.indexedFiles + indexing.skippedFiles || profile.indexedFileCount || 0,
    }),
    formatEnrichmentStatus(t, enrichment),
  ];
  const when = relativeTimeText(locale, nowMs, profile.lastIndexedAt);
  if (when !== undefined) bits.push(t("settings.indexProfiles.updatedAgo", { when }));

  const badge = resolveIndexStatusBadge({ t, ...input });
  if (!badge && !profile.lastIndexedAt && !indexing.lastIndexedAt) {
    return {
      kind: "off",
      text: [
        t("settings.indexProfiles.notIndexed"),
        ...bits,
        t("settings.indexProfiles.startManually"),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  }
  const label = badge?.label ?? column?.label;
  if (label) bits.unshift(label);
  return {
    kind: badge ? "warn" : "ok",
    text: bits.filter(Boolean).join(" · "),
    title: badge?.title ?? column?.tooltip,
  };
}

const RELATIVE_TIME_UNITS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
] as const;

export function relativeTimeText(
  locale: string,
  nowMs: number,
  iso: string | undefined,
): string | undefined {
  const delta = Date.parse(iso ?? "") - nowMs;
  if (!Number.isFinite(delta)) return undefined;

  const [unit, ms] = RELATIVE_TIME_UNITS.find(([, size]) => Math.abs(delta) >= size) ?? [
    "second",
    1_000,
  ];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }).format(
    Math.trunc(delta / ms),
    unit,
  );
}
