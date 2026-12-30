import type { App } from "obsidian";

import type { McpLaunchTrustPort } from "@application/ports";

const STORAGE_KEY = "attest-mcp-launch-trust";
const MAX_RECORDS = 256;
const MAX_PROFILE_ID_CHARS = 200;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Keeps the launch digests this device confirmed in Obsidian's vault-scoped local storage, never
 * in `data.json`, so a profile that arrives through sync or a shared vault is not trusted here.
 * The stored value is read as untrusted data: only bounded profile ids with SHA-256 digests count.
 */
export class ObsidianMcpLaunchTrust implements McpLaunchTrustPort {
  constructor(private readonly app: Pick<App, "loadLocalStorage" | "saveLocalStorage">) {}

  isConfirmed(profileId: string, digest: string): boolean {
    return this.read().get(profileId) === digest;
  }

  confirm(profileId: string, digest: string): void {
    if (!validRecord(profileId, digest)) return;
    const records = this.read();
    records.delete(profileId);
    records.set(profileId, digest);
    this.write(records);
  }

  forget(profileId: string): void {
    const records = this.read();
    if (records.delete(profileId)) this.write(records);
  }

  private read(): Map<string, string> {
    const records = new Map<string, string>();
    let stored: unknown;
    try {
      stored = this.app.loadLocalStorage(STORAGE_KEY);
    } catch {
      return records;
    }
    if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return records;
    for (const [profileId, digest] of Object.entries(stored)) {
      if (records.size >= MAX_RECORDS) break;
      if (typeof digest === "string" && validRecord(profileId, digest)) {
        records.set(profileId, digest);
      }
    }
    return records;
  }

  private write(records: Map<string, string>): void {
    const kept = [...records].slice(-MAX_RECORDS);
    try {
      this.app.saveLocalStorage(STORAGE_KEY, kept.length > 0 ? Object.fromEntries(kept) : null);
    } catch {
      return;
    }
  }
}

function validRecord(profileId: string, digest: string): boolean {
  return (
    profileId.length > 0 && profileId.length <= MAX_PROFILE_ID_CHARS && DIGEST_PATTERN.test(digest)
  );
}
