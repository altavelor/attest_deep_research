import { mcpMasterState } from "@apps/obsidian/ui/chat/mcp/mcpMasterRow";
import { readMcpServerProfiles } from "@core/mcp";
import { mcpServerProfile } from "../support/mcpProfiles";

const stdio = readMcpServerProfiles([
  { id: "files", name: "Files", transport: { kind: "stdio", command: "fs", args: [], env: [] } },
])[0]!;
const server = (profile = mcpServerProfile("a", true), enabled = true) => ({
  profile,
  enabled,
  overridden: false,
});

describe("mcpMasterState", () => {
  it("is on only when every server of an available transport is on and counts those alone", () => {
    const http = (id: string, enabled: boolean) => server(mcpServerProfile(id, enabled), enabled);

    expect(mcpMasterState([http("a", true), http("b", true)], true)).toEqual({
      on: 2,
      total: 2,
      checked: true,
    });
    expect(mcpMasterState([http("a", true), http("b", false)], true).checked).toBe("mixed");
    expect(mcpMasterState([http("a", false), http("b", false)], true).checked).toBe(false);
    expect(mcpMasterState([http("a", true), server(stdio, false)], false)).toEqual({
      on: 1,
      total: 1,
      checked: true,
    });
    expect(mcpMasterState([server(stdio)], false)).toEqual({ on: 0, total: 0, checked: false });
  });
});
