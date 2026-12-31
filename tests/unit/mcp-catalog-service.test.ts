import { describe, expect, it, vi } from "vitest";

import { readMcpServerProfiles, type McpCatalogSnapshot, type McpServerProfile } from "@core/mcp";
import { McpCatalogService } from "@application/use-cases/mcp";
import { settle } from "../support/async";

function profiles(count: number) {
  return readMcpServerProfiles(
    Array.from({ length: count }, (_, index) => ({
      id: `p${index}`,
      name: `Server ${index}`,
      transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
    })),
  );
}

function pendingClient() {
  const finishers: Array<() => void> = [];
  const failers = new Map<string, (error: Error) => void>();
  const inspect = vi.fn(
    (profile: McpServerProfile) =>
      new Promise<McpCatalogSnapshot>((resolve, reject) => {
        finishers.push(() => resolve({} as McpCatalogSnapshot));
        failers.set(profile.id, reject);
      }),
  );
  return { client: { inspect, dispose: async () => {} }, inspect, finishers, failers };
}

describe("MCP catalog service", () => {
  it("holds a fourth simultaneous check until a slot frees up", async () => {
    const { client, inspect, finishers } = pendingClient();
    const service = new McpCatalogService(client);

    for (const profile of profiles(4)) void service.check(profile);
    await settle();
    expect(inspect).toHaveBeenCalledTimes(3);

    finishers[0]();
    await settle();
    expect(inspect).toHaveBeenCalledTimes(4);
  });

  it("returns the running check when the same profile is checked again", async () => {
    const { client, inspect } = pendingClient();
    const service = new McpCatalogService(client);
    const [profile] = profiles(1);

    const first = service.check(profile);
    const second = service.check(profile);
    await settle();

    expect(second).toBe(first);
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it("frees the slot of a cancelled check, drops a cancelled waiter and refuses checks once disposed", async () => {
    const { client, inspect, failers } = pendingClient();
    const onCheckFailed = vi.fn();
    const service = new McpCatalogService(client, { onCheckFailed });
    const all = profiles(5);
    const checks = all.map((profile) => service.check(profile).catch((error: Error) => error));
    await settle();

    service.cancel("p3");
    service.cancel("p0");
    await settle();
    expect(inspect.mock.calls.map(([profile]) => profile.id)).toEqual(["p0", "p1", "p2", "p4"]);
    failers.get("p1")!(new Error("socket hang up"));
    expect(await checks[0]).toMatchObject({ name: "AbortError" });
    expect(await checks[3]).toMatchObject({ name: "AbortError" });
    expect(await checks[1]).toMatchObject({ ok: false, error: { code: "mcp-unreachable" } });
    expect(onCheckFailed).toHaveBeenCalledTimes(1);

    service.dispose();
    await expect(service.check(profiles(6)[5])).rejects.toMatchObject({ name: "AbortError" });
    expect(inspect).toHaveBeenCalledTimes(4);
  });
});
