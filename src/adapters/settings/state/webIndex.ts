import { isRecord } from "@shared";
import type { WebIndexSettings } from "../types";

export const WEB_INDEX_BYTES_PER_MB = 1_000_000;
export type WebIndexLimitRange = { min: number; max: number; step: number; fallback: number };
export const WEB_INDEX_CHAT_LIMIT_MB = { min: 10, max: 200, step: 10, fallback: 50 };
export const WEB_INDEX_TOTAL_LIMIT_MB = { min: 200, max: 5_000, step: 100, fallback: 500 };

/** Reads the web index settings from untrusted saved data, replacing each invalid field with its default. */
export function readWebIndexSettings(value: unknown): WebIndexSettings {
  const stored: Record<string, unknown> = isRecord(value) ? value : {};
  const id =
    typeof stored.embeddingModelProfileId === "string" ? stored.embeddingModelProfileId : "";
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : true,
    model: stored.model === "embedding" ? "embedding" : "profile",
    ...(id ? { embeddingModelProfileId: id } : {}),
    chatLimitMb: readLimit(stored.chatLimitMb, WEB_INDEX_CHAT_LIMIT_MB),
    totalLimitMb: readLimit(stored.totalLimitMb, WEB_INDEX_TOTAL_LIMIT_MB),
  };
}

function readLimit(value: unknown, range: WebIndexLimitRange): number {
  return (
    (typeof value === "number" ? clampWebIndexLimit(value, range) : undefined) ?? range.fallback
  );
}

/** Rounds a size limit to the range step and clamps it to the range, or returns undefined for a non-finite value. */
export function clampWebIndexLimit(value: number, range: WebIndexLimitRange): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const rounded = Math.round(value / range.step) * range.step;
  return Math.min(range.max, Math.max(range.min, rounded));
}
