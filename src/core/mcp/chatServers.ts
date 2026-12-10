import { MCP_CHAT_OVERRIDES_LIMIT, MCP_SERVER_ID_CHARS } from "./limits";
import type { McpServerProfile } from "./profile";

export type McpServerOverrides = Record<string, boolean>;

export interface ChatMcpServer {
  profile: McpServerProfile;
  enabled: boolean;
  overridden: boolean;
}

/**
 * Reads stored per-chat server overrides without trusting their shape. Only
 * non-empty string keys with boolean values survive, at most a bounded number of
 * them; anything else, or an empty result, yields undefined.
 */
export function readMcpServerOverrides(value: unknown): McpServerOverrides | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = new Map<string, boolean>();
  try {
    for (const key in value) {
      if (entries.size >= MCP_CHAT_OVERRIDES_LIMIT) break;
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (key.length === 0 || key.length > MCP_SERVER_ID_CHARS) continue;
      const enabled: unknown = (value as Record<string, unknown>)[key];
      if (typeof enabled === "boolean") entries.set(key, enabled);
    }
  } catch {
    return undefined;
  }
  return overridesFrom(entries);
}

/** Lists every configured server in settings order with its effective state in the chat. */
export function resolveChatMcpServers(
  profiles: readonly McpServerProfile[],
  overrides: McpServerOverrides | undefined,
): ChatMcpServer[] {
  const stored = overrideMap(overrides);
  return profiles.map((profile) => {
    const override = stored.get(profile.id);
    const overridden = override !== undefined && override !== profile.enabledByDefault;
    return { profile, enabled: overridden ? override : profile.enabledByDefault, overridden };
  });
}

/** Records the chat's choice for one server, keeping only differences from its default. */
export function setChatMcpServerEnabled(
  profiles: readonly McpServerProfile[],
  overrides: McpServerOverrides | undefined,
  serverId: string,
  enabled: boolean,
): McpServerOverrides | undefined {
  const entries = differingOverrides(profiles, overrides);
  const profile = profiles.find((candidate) => candidate.id === serverId);
  if (profile) {
    if (enabled === profile.enabledByDefault) entries.delete(serverId);
    else entries.set(serverId, enabled);
  }
  return overridesFrom(entries);
}

/** Drops overrides of removed servers and overrides that equal the server's default. */
export function pruneMcpServerOverrides(
  profiles: readonly McpServerProfile[],
  overrides: McpServerOverrides | undefined,
): McpServerOverrides | undefined {
  return overridesFrom(differingOverrides(profiles, overrides));
}

function differingOverrides(
  profiles: readonly McpServerProfile[],
  overrides: McpServerOverrides | undefined,
): Map<string, boolean> {
  const stored = overrideMap(overrides);
  const entries = new Map<string, boolean>();
  for (const profile of profiles) {
    const override = stored.get(profile.id);
    if (override !== undefined && override !== profile.enabledByDefault) {
      entries.set(profile.id, override);
    }
  }
  return entries;
}

function overrideMap(overrides: McpServerOverrides | undefined): Map<string, boolean> {
  const map = new Map<string, boolean>();
  if (!overrides) return map;
  for (const [key, enabled] of Object.entries(overrides)) {
    if (typeof enabled === "boolean") map.set(key, enabled);
  }
  return map;
}

function overridesFrom(entries: Map<string, boolean>): McpServerOverrides | undefined {
  if (entries.size === 0) return undefined;
  const result = Object.create(null) as McpServerOverrides;
  for (const [key, enabled] of entries) result[key] = enabled;
  return result;
}
