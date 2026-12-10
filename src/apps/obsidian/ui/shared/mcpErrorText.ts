import { MCP_ERROR_MESSAGES, type McpErrorCode } from "@core/mcp";
import type { Translate } from "@adapters/i18n";

const MCP_ERROR_CODES = new Set(Object.keys(MCP_ERROR_MESSAGES));

/** Names an error code in the interface language, reading an unknown code as an unreachable server. */
export function mcpErrorText(t: Translate, code: string): string {
  return MCP_ERROR_CODES.has(code)
    ? t(`mcp.error.${code as McpErrorCode}`)
    : t("mcp.error.mcp-unreachable");
}
