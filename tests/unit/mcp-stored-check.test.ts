import { describe, expect, it, vi } from "vitest";

import { McpChangeNotifier, checkStoredMcpServer } from "@apps/obsidian/composition/mcpStoredCheck";
import type { McpCheckOutcome, McpServerProfile } from "@core/mcp";
import { mcpProfileWithTools, mcpServerProfile } from "../support/mcpProfiles";

const failure: McpCheckOutcome = {
  ok: false,
  error: { code: "mcp-timeout", message: "timeout", at: "t" },
};

function setup(docs: McpServerProfile = mcpServerProfile("docs", false)) {
  const settings = { mcpServers: [docs, mcpServerProfile("web", true)] };
  let finish: (outcome: McpCheckOutcome) => void = () => {};
  let fail: (reason: unknown) => void = () => {};
  const catalog = {
    check: vi.fn(
      () =>
        new Promise<McpCheckOutcome>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    ),
  };
  const changes = new McpChangeNotifier();
  changes.subscribe(() => {
    throw new Error("listener failed");
  });
  const seen: (McpServerProfile | undefined)[] = [];
  changes.subscribe(() => seen.push(settings.mcpServers.find((p) => p.id === "docs")));
  const saveSettings = vi.fn(async () => {});
  const forgetServer = vi.fn();
  const run = checkStoredMcpServer(
    { getSettings: () => settings, saveSettings },
    catalog,
    changes,
    "docs",
    { forgetServer },
  );
  return {
    forgetServer,
    settings,
    run,
    saveSettings,
    seen,
    finish: (o: McpCheckOutcome) => finish(o),
    fail: (r: unknown) => fail(r),
  };
}

describe("checkStoredMcpServer", () => {
  it("applies the outcome to the profile stored at the end and notifies before saving", async () => {
    const harness = setup();
    const [docs, web] = harness.settings.mcpServers;
    const edited: McpServerProfile = {
      ...docs!,
      name: "Renamed",
      enabledByDefault: true,
      modelAccess: { deniedTools: ["x"], deniedPrompts: [], deniedResources: [] },
    };
    harness.settings.mcpServers = [edited, web!];
    harness.finish(failure);
    await harness.run;

    expect(harness.settings.mcpServers).toEqual([
      { ...edited, lastCheckError: failure.error },
      web,
    ]);
    expect(harness.seen).toEqual([harness.settings.mcpServers[0]]);
    expect(harness.saveSettings).toHaveBeenCalledTimes(1);
  });

  it("drops the outcome when the transport changed or the profile was deleted", async () => {
    for (const change of [
      (profiles: McpServerProfile[]) =>
        profiles.map((p) =>
          p.id === "docs"
            ? {
                ...p,
                transport: { kind: "streamable-http" as const, url: "https://x/mcp", headers: [] },
              }
            : p,
        ),
      (profiles: McpServerProfile[]) => profiles.filter((p) => p.id !== "docs"),
    ]) {
      const harness = setup();
      const changed = change(harness.settings.mcpServers);
      harness.settings.mcpServers = changed;
      harness.finish(failure);
      await harness.run;
      expect(harness.settings.mcpServers).toBe(changed);
      expect([harness.seen, harness.saveSettings.mock.calls]).toEqual([[], []]);
    }
  });

  it("forgets chat permissions only when a known catalog item changed", async () => {
    const stored = mcpProfileWithTools("docs", "Docs", ["search"]);
    const forgotten = [];
    for (const readOnlyHint of [false, true]) {
      const harness = setup(stored);
      const tool = { ...stored.catalog!.tools[0]!, readOnlyHint };
      harness.finish({ ok: true, catalog: { ...stored.catalog!, tools: [tool] } });
      await harness.run;
      forgotten.push(harness.forgetServer.mock.calls);
    }
    expect(forgotten).toEqual([[], [["docs"]]]);
  });

  it("propagates a cancelled check without writing", async () => {
    const harness = setup();
    const before = harness.settings.mcpServers;
    const reason = new Error("cancelled");
    harness.fail(reason);
    await expect(harness.run).rejects.toBe(reason);
    expect(harness.settings.mcpServers).toBe(before);
    expect(harness.saveSettings).not.toHaveBeenCalled();
  });
});
