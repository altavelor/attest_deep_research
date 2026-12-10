import { MCP_ITEM_KINDS, summarizeMcpAccess, type McpServerProfile } from "@core/mcp";
import type { MessageKey, Translate } from "@adapters/i18n";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const SUMMARY_KEYS = {
  tool: "mcp.settings.status.summary.tools",
  prompt: "mcp.settings.status.summary.prompts",
  resource: "mcp.settings.status.summary.resources",
} as const satisfies Record<string, MessageKey>;

/** Joins the allowed and total counts of each catalog kind, leaving out kinds the server has none of. */
export function mcpAccessSummary(t: Translate, profile: McpServerProfile): string {
  const summary = summarizeMcpAccess(profile);
  const kinds = MCP_ITEM_KINDS.filter((kind) => summary[kind].total > 0);
  return (kinds.length > 0 ? kinds : (["tool"] as const))
    .map((kind) => t(SUMMARY_KEYS[kind], summary[kind]))
    .join(" · ");
}

/** Says how long ago a check ran, switching to the calendar date after a day. */
export function mcpCheckedWhen(t: Translate, checkedAt: string, now: Date): string {
  const at = new Date(checkedAt);
  if (Number.isNaN(at.getTime())) return checkedAt;
  const elapsed = Math.max(0, now.getTime() - at.getTime());
  if (elapsed < MINUTE_MS) return t("mcp.catalog.time.now");
  if (elapsed < HOUR_MS) {
    return t("mcp.catalog.time.minutes", { count: Math.floor(elapsed / MINUTE_MS) });
  }
  if (elapsed < DAY_MS) {
    return t("mcp.catalog.time.hours", { count: Math.floor(elapsed / HOUR_MS) });
  }
  return at.toLocaleDateString();
}

/** Formats a resource size in kilobytes, rounded up so a tiny file never reads as zero. */
export function mcpSizeText(t: Translate, size: number): string {
  return t("mcp.catalog.sizeKb", { size: Math.max(1, Math.ceil(size / 1024)) });
}
