import {
  pruneMcpServerOverrides,
  readMcpServerOverrides,
  resolveChatMcpServers,
  setChatMcpServerEnabled,
} from "@core/mcp";
import { mcpServerProfile } from "../support/mcpProfiles";

const tracker = mcpServerProfile("tracker", true);
const docs = mcpServerProfile("docs", false);
const profiles = [tracker, docs];

function enabledIds(overrides: Record<string, boolean> | undefined, list = profiles): string[] {
  return resolveChatMcpServers(list, overrides)
    .filter((server) => server.enabled)
    .map((server) => server.profile.id);
}

describe("chat MCP server set", () => {
  it("follows the settings defaults when the chat has no overrides", () => {
    expect(resolveChatMcpServers(profiles, undefined)).toEqual([
      { profile: tracker, enabled: true, overridden: false },
      { profile: docs, enabled: false, overridden: false },
    ]);
  });

  it("stores only differences from the default and drops them when the default returns", () => {
    const enabled = setChatMcpServerEnabled(profiles, undefined, "docs", true);
    expect(enabled).toEqual({ docs: true });
    expect(resolveChatMcpServers(profiles, enabled)[1]).toMatchObject({
      enabled: true,
      overridden: true,
    });

    expect(setChatMcpServerEnabled(profiles, enabled, "docs", false)).toBeUndefined();
  });

  it("lets a chat without an override follow a changed default while an override holds", () => {
    const changed = [mcpServerProfile("tracker", false), docs];
    const overridden = setChatMcpServerEnabled(profiles, undefined, "tracker", false);
    const keptOn = { tracker: true };

    expect(enabledIds(undefined, changed)).toEqual([]);
    expect(enabledIds(keptOn, changed)).toEqual(["tracker"]);
    expect(enabledIds(overridden, [mcpServerProfile("tracker", true), docs])).toEqual([]);
  });

  it("prunes overrides of removed servers and overrides equal to the default", () => {
    expect(pruneMcpServerOverrides([docs], { tracker: false, docs: true })).toEqual({ docs: true });
    expect(pruneMcpServerOverrides(profiles, { tracker: true, gone: true })).toBeUndefined();
  });

  it("reads only non-empty string keys with boolean values from stored data", () => {
    expect(readMcpServerOverrides({ a: true, b: "yes", "": false })).toEqual({ a: true });
    expect(readMcpServerOverrides([true])).toBeUndefined();
  });

  it("keeps a stored __proto__ key as data without touching the prototype", () => {
    const read = readMcpServerOverrides(JSON.parse('{"__proto__": true, "constructor": false}'));

    expect(Object.keys(read ?? {})).toEqual(["__proto__", "constructor"]);
    expect(Object.getPrototypeOf(read)).toBeNull();
    expect(enabledIds(read, [mcpServerProfile("__proto__", false)])).toEqual(["__proto__"]);
  });

  it("reads at most a bounded number of stored overrides", () => {
    const huge = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`s${index}`, true]));

    expect(Object.keys(readMcpServerOverrides(huge) ?? {})).toHaveLength(256);
  });
});
