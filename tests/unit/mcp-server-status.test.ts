import { describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { mcpServerStatus } from "@apps/obsidian/ui/chat/mcp/mcpServerRow";
import { mcpServerProfile } from "../support/mcpProfiles";

const t = createTranslator("en").t;
const ctx = { t, checking: false, modelToolless: false };

describe("mcpServerStatus", () => {
  it("shows a stale catalog as outdated instead of connected", () => {
    const profile = { ...mcpServerProfile("a", true), catalogStale: true };
    const status = mcpServerStatus({ profile, enabled: true, overridden: false }, ctx, true);
    expect(status).toBe(t("mcp.settings.status.stale"));
  });
});
