import { describe, expect, it } from "vitest";

import { mcpButtonState } from "@apps/obsidian/ui/chat/mcp";
import type { ChatMcpServer, McpServerProfile } from "@core/mcp";
import { mcpServerProfile } from "../support/mcpProfiles";

function server(profile: McpServerProfile, enabled = true): ChatMcpServer {
  return { profile, enabled, overridden: false };
}

describe("mcpButtonState", () => {
  it("U1 hides the button when no server is configured", () => {
    expect(mcpButtonState({ servers: [], desktop: true, modelToolless: false })).toBeNull();
  });

  it("U2 counts enabled servers with a failed check, a stale catalog, an unconfirmed command or a transport this device cannot run", () => {
    const failed: McpServerProfile = {
      ...mcpServerProfile("failed", true),
      lastCheckError: { code: "mcp-timeout", message: "timeout", at: "t" },
    };
    const stdio: McpServerProfile = {
      ...mcpServerProfile("stdio", true),
      transport: { kind: "stdio", command: "npx", args: [], env: [] },
    };
    const stale: McpServerProfile = { ...mcpServerProfile("stale", true), catalogStale: true };
    const disabledFailed = { ...failed, id: "off" };
    const servers = [
      server(failed),
      server(stdio),
      server(stale),
      server(mcpServerProfile("ok", true)),
      server(disabledFailed, false),
    ];
    expect(mcpButtonState({ servers, desktop: false, modelToolless: false })).toEqual({
      enabledCount: 4,
      errorCount: 3,
      modelToolless: false,
    });
    expect(
      mcpButtonState({
        servers: [server(stdio)],
        desktop: true,
        modelToolless: true,
        launchAllowed: () => false,
      }),
    ).toEqual({ enabledCount: 1, errorCount: 1, modelToolless: true });
  });
});
