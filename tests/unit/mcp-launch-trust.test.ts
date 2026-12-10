import { mcpLaunchDigest } from "@adapters/mcp";
import { ObsidianMcpLaunchTrust } from "@apps/obsidian/mcpLaunchTrust";
import type { McpStdioTransport } from "@core/mcp";

const transport: McpStdioTransport = {
  kind: "stdio",
  command: "srv",
  args: ["a", "b"],
  env: [
    { name: "A", value: "1", secret: false },
    { name: "B", value: "2", secret: true },
  ],
};

function storage(initial: unknown) {
  const values = new Map<string, unknown>([["attest-mcp-launch-trust", initial]]);
  return {
    values,
    loadLocalStorage: (key: string) => values.get(key) ?? null,
    saveLocalStorage: (key: string, data: unknown) => void values.set(key, data),
  };
}

describe("MCP launch fingerprint", () => {
  it("keeps argument order and ignores environment order", () => {
    const digest = mcpLaunchDigest(transport);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(mcpLaunchDigest({ ...transport, env: [...transport.env].reverse() })).toBe(digest);
    expect(mcpLaunchDigest({ ...transport, args: ["b", "a"] })).not.toBe(digest);
    expect(mcpLaunchDigest({ ...transport, cwd: "/w" })).not.toBe(digest);
    expect(mcpLaunchDigest({ ...transport, cwd: "" })).toBe(digest);
  });

  it("pins the environment the process receives, where the last duplicate name wins", () => {
    const first = { name: "A", value: "1", secret: false };
    const second = { name: "A ", value: "2", secret: false };
    const digest = mcpLaunchDigest({ ...transport, env: [first, second] });

    expect(mcpLaunchDigest({ ...transport, env: [second, first] })).not.toBe(digest);
    expect(mcpLaunchDigest({ ...transport, env: [{ ...second, name: "A" }] })).toBe(digest);
  });
});

describe("ObsidianMcpLaunchTrust", () => {
  it("trusts only well-formed stored digests and stores nothing but digests", () => {
    const digest = mcpLaunchDigest(transport);
    const store = storage({ good: digest, bad: "srv a b", long: 5, ["x".repeat(201)]: digest });
    const trust = new ObsidianMcpLaunchTrust(store);

    expect(trust.isConfirmed("good", digest)).toBe(true);
    expect(trust.isConfirmed("bad", "srv a b")).toBe(false);
    trust.confirm("next", digest);
    trust.forget("good");
    expect(store.values.get("attest-mcp-launch-trust")).toEqual({ next: digest });
    expect(new ObsidianMcpLaunchTrust(storage(["good", digest])).isConfirmed("0", "good")).toBe(
      false,
    );
  });
});
