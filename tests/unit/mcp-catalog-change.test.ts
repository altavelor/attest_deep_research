import { describe, expect, it } from "vitest";

import { mcpCatalogItemsChanged, type McpCatalogSnapshot } from "@core/mcp";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const base: McpCatalogSnapshot = {
  ...mcpProfileWithTools("t", "T", ["search", "edit"]).catalog!,
  prompts: [{ name: "triage", arguments: [{ name: "id", required: true }] }],
  resources: [{ uri: "tracker://labels", name: "Labels" }],
};

function variant(change: (catalog: McpCatalogSnapshot) => Partial<McpCatalogSnapshot>) {
  return mcpCatalogItemsChanged(base, { ...base, ...change(base) });
}

describe("mcpCatalogItemsChanged", () => {
  it("flags changed or removed known items and ignores additions", () => {
    expect([
      mcpCatalogItemsChanged(undefined, base),
      variant(() => ({ checkedAt: "later" })),
      variant((c) => ({ tools: [...c.tools, { ...c.tools[0]!, name: "new" }] })),
      variant((c) => ({ tools: [{ ...c.tools[0]!, readOnlyHint: true }, c.tools[1]!] })),
      variant((c) => ({ tools: [c.tools[0]!, { ...c.tools[1]!, inputSchema: { type: "x" } }] })),
      variant((c) => ({ tools: [c.tools[0]!] })),
      variant(() => ({ prompts: [{ name: "triage", arguments: [] }] })),
      variant(() => ({ resources: [{ uri: "tracker://labels", name: "Labels", mimeType: "a" }] })),
    ]).toEqual([false, false, false, true, true, true, true, true]);
  });
});
