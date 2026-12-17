import { describe, expect, it, vi } from "vitest";

import { McpConnectionPool, type McpRequestLogEntry } from "@adapters/mcp";
import { McpCatalogService } from "@application/use-cases/mcp";
import { loadDesktopProcessApi } from "@apps/obsidian/desktopProcess";
import { MCP_ERROR_MESSAGES, type McpError } from "@core/mcp";
import {
  createFakeMcpLaunchTrust,
  createFakeMcpProcessLauncher,
  createFakeNodeChild,
  type FakeMcpProcessScript,
} from "../support/mcpFakeProcess";
import { mcpStdioProfile } from "../support/mcpProfiles";
import { settle } from "../support/async";

const profile = mcpStdioProfile("files");
const never = new AbortController().signal;

function setup(script: FakeMcpProcessScript = {}) {
  const fake = createFakeMcpProcessLauncher({
    ...script,
    results: { "tools/call": () => ({ content: [] }), ...script.results },
  });
  const pool = new McpConnectionPool({
    fetch: () => Promise.reject(new Error("no network")),
    desktop: true,
    clientInfo: { name: "attest", version: "test" },
    processLauncher: fake.launcher,
    launchTrust: createFakeMcpLaunchTrust(profile, mcpStdioProfile("check")),
  });
  return { ...fake, pool };
}

describe("MCP stdio sessions in the connection pool", () => {
  it("shares one process and one initialize and cancels an aborted call without stopping it", async () => {
    const { pool, spawns } = setup();
    const { pool: slowPool, spawns: slowSpawns } = setup({ silent: ["tools/call"] });
    await Promise.all([
      pool.callTool(profile, "a", {}, never),
      pool.callTool(profile, "b", {}, never),
    ]);
    const controller = new AbortController();
    const aborted = slowPool
      .callTool(profile, "slow", {}, controller.signal)
      .catch(() => "aborted");
    await settle();
    controller.abort();

    expect(await aborted).toBe("aborted");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.process.requests("initialize")).toHaveLength(1);
    expect(spawns[0]!.process.requests("tools/call")).toHaveLength(2);
    expect(slowSpawns[0]!.process.requests("notifications/cancelled")).toEqual([
      expect.objectContaining({ params: { requestId: 2, reason: "cancelled" } }),
    ]);
    expect(slowSpawns[0]!.process.kills).toEqual([]);
  });

  it("fails calls fast after a crash until the profile is released", async () => {
    const { pool, spawns } = setup();
    await pool.callTool(profile, "a", {}, never);
    spawns[0]!.process.exit(1);

    const retries = await Promise.all(
      [1, 2, 3].map(() => pool.callTool(profile, "a", {}, never).catch((error: Error) => error)),
    );
    const check = await pool.inspect(profile, never).catch((error: Error) => error);
    expect((check as { code?: string }).code).toBe("mcp-unreachable");
    expect(spawns).toHaveLength(1);
    await pool.release(profile.id);
    await pool.callTool(profile, "a", {}, never);

    expect(retries.map((error) => (error as { code?: string }).code)).toEqual([
      "mcp-unreachable",
      "mcp-unreachable",
      "mcp-unreachable",
    ]);
    expect(spawns).toHaveLength(2);
  });

  it("starts only a launch confirmed on this device, exactly as confirmed", async () => {
    const { pool, spawns } = setup();
    const synced = mcpStdioProfile("synced");
    const refusals = [
      await pool.inspect(synced, never).catch((error: Error) => error),
      await pool.callTool(synced, "a", {}, never).catch((error: Error) => error),
    ];
    await pool.callTool(profile, "a", {}, never);
    const changedArgs = { ...profile, transport: { ...profile.transport, args: ["--root", "/"] } };
    const changedEnv = {
      ...profile,
      transport: {
        ...profile.transport,
        env: [{ name: "TOKEN", value: "other-token", secret: true }],
      },
    } as typeof profile;
    refusals.push(
      await pool
        .callTool(changedArgs as typeof profile, "a", {}, never)
        .catch((error: Error) => error),
      await pool.inspect(changedEnv, never).catch((error: Error) => error),
    );

    expect(
      refusals.map((error) => [(error as McpError).code, (error as McpError).message]),
    ).toEqual(
      Array.from({ length: 4 }, () => [
        "mcp-launch-not-confirmed",
        MCP_ERROR_MESSAGES["mcp-launch-not-confirmed"],
      ]),
    );
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.process.kills).toEqual([false]);
  });

  it("refuses stdio on a mobile pool even with a launcher", async () => {
    const fake = createFakeMcpProcessLauncher();
    const pool = new McpConnectionPool({
      fetch: () => Promise.reject(new Error("no network")),
      desktop: false,
      clientInfo: { name: "attest", version: "test" },
      processLauncher: fake.launcher,
    });

    const error = await pool.inspect(profile, never).catch((caught: Error) => caught);

    expect((error as { code?: string }).code).toBe("mcp-platform-unsupported");
    expect(fake.spawns).toHaveLength(0);
  });

  it("keeps the path and arguments of a failed launch out of the check error and the log", async () => {
    const node = createFakeNodeChild(undefined);
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      require: () => ({
        spawn: () => {
          queueMicrotask(() =>
            node.fire(
              "error",
              Object.assign(new Error("spawn /Users/me/bin/fs-server ENOENT"), {
                code: "ENOENT",
                path: "/Users/me/bin/fs-server",
                spawnargs: ["--root", "/Users/me/Vault"],
              }),
            ),
          );
          return node.child;
        },
      }),
    });
    const logged: McpRequestLogEntry[] = [];
    const failing = mcpStdioProfile("files", {
      command: "/Users/me/bin/fs-server",
      args: ["--root", "/Users/me/Vault"],
    });
    try {
      const pool = new McpConnectionPool({
        fetch: () => Promise.reject(new Error("no network")),
        desktop: true,
        clientInfo: { name: "attest", version: "test" },
        processLauncher: loadDesktopProcessApi(),
        launchTrust: createFakeMcpLaunchTrust(failing),
        log: { logResponse: (entry) => logged.push(entry) },
      });
      const outcome = await new McpCatalogService(pool).check(failing);

      expect(outcome).toMatchObject({ ok: false, error: { code: "mcp-unreachable" } });
      expect(JSON.stringify([outcome, logged])).not.toMatch(/Users|--root/);
      expect(logged).toEqual([
        expect.objectContaining({ stderr: "The process failed (ENOENT).\n" }),
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stops the call and inspection processes synchronously on dispose", async () => {
    const { pool, spawns } = setup({ answer: false });
    const inspection = pool.inspect(mcpStdioProfile("check"), never).catch(() => "stopped");
    const call = pool.callTool(profile, "a", {}, never).catch(() => "stopped");

    void pool.dispose();

    expect(spawns.map((spawn) => spawn.process.kills)).toEqual([[false], [false]]);
    expect(await Promise.all([inspection, call])).toEqual(["stopped", "stopped"]);
    await settle();
  });
});
