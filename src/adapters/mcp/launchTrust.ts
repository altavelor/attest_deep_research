import { mcpLaunchCanonical, type McpServerProfile, type McpStdioTransport } from "@core/mcp";
import type { McpLaunchTrustPort } from "@application/ports";
import { sha256Hex } from "@shared";

/** Hashes the exact launch of a local server with SHA-256; only this digest is ever stored. */
export function mcpLaunchDigest(transport: McpStdioTransport): string {
  return sha256Hex(mcpLaunchCanonical(transport));
}

/** Tells whether a profile may start here: HTTP servers always, a local command only when this device confirmed its exact launch. */
export function mcpLaunchConfirmed(
  trust: McpLaunchTrustPort | undefined,
  profile: McpServerProfile,
): boolean {
  if (profile.transport.kind !== "stdio") return true;
  return trust?.isConfirmed(profile.id, mcpLaunchDigest(profile.transport)) ?? false;
}

/** Records on this device that the user allowed the profile's exact local command; HTTP profiles need no record. */
export function confirmMcpLaunch(trust: McpLaunchTrustPort, profile: McpServerProfile): void {
  if (profile.transport.kind === "stdio") {
    trust.confirm(profile.id, mcpLaunchDigest(profile.transport));
  }
}
