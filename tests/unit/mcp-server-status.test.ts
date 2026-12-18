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
    expect(status).toBe(
      `${t("mcp.settings.status.stale")} · ${t("mcp.chatModal.status.defaultOn")}`,
    );
  });

  it("shows only the default note for a server that is off", () => {
    const status = (enabledByDefault: boolean, overridden: boolean) =>
      mcpServerStatus(
        { profile: mcpServerProfile("a", enabledByDefault), enabled: false, overridden },
        ctx,
        true,
      );

    expect(status(true, true)).toBe("On by default");
    expect(status(false, false)).toBe("Off by default");
  });
});
