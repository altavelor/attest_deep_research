import { isRecord } from "@shared";
import type { WebIndexSettings } from "../types";

export const WEB_INDEX_BYTES_PER_MB = 1_000_000;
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

function readLimit(value: unknown, range: typeof WEB_INDEX_CHAT_LIMIT_MB): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return range.fallback;
  const rounded = Math.round(value / range.step) * range.step;
  return Math.min(range.max, Math.max(range.min, rounded));
}
