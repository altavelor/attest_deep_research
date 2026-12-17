import type { McpServerProfile, McpStdioTransport } from "./profile";

export type McpLaunchCheck = (profile: McpServerProfile) => boolean;

/** Builds the environment a local server process receives: trimmed names, empty names dropped and the last duplicate winning. */
export function mcpEffectiveEnv(transport: McpStdioTransport): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of transport.env) {
    const name = entry.name.trim();
    if (name) env[name] = entry.value;
  }
  return env;
}

/**
 * Writes the exact launch of a local server as canonical text for its device fingerprint: the
 * command, the arguments in order, the working directory as launched and the effective
 * environment sorted by name. The text holds secret values and is only ever hashed, never stored.
 */
export function mcpLaunchCanonical(transport: McpStdioTransport): string {
  const env = Object.entries(mcpEffectiveEnv(transport)).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return JSON.stringify([transport.command, transport.args, transport.cwd || null, env]);
}
