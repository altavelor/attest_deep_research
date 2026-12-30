import { describe, expect, it } from "vitest";

import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { webEvidenceId } from "@application/sources";
import { mcpSourceUrl } from "@core/retrieval";

describe("stored MCP pages in the evidence registry", () => {
  it("hands out one handle per internal address that takes no web page slot, and records its reads as MCP calls", () => {
    const registry = new ResearchEvidenceRegistry({ maxOpenedWebPages: 0 });
    const origin = { serverId: "docs", serverName: "Docs", tool: "read" };
    const url = mcpSourceUrl("docs", "a".repeat(64));
    const page = { url, title: "Docs › read", snippet: "", origin };

    const handle = registry.registerMcpPage(page, { callId: "c1" });
    registry.upgradeWebPage(handle.resultId, {
      content: "",
      finalUrl: url,
      truncated: false,
      callId: "c2",
      version: "v1",
    });
    const accepted = registry.addWebPassages(
      handle.resultId,
      [{ offset: 10, text: "found" }],
      "c3",
    );

    expect(registry.registerMcpPage(page, { callId: "c4" })).toEqual(handle);
    expect(handle).toEqual({
      resultId: expect.any(String),
      evidenceId: webEvidenceId(url),
      canonicalUrl: url,
    });
    expect(registry.resolveWebResult(handle.resultId)?.source.mcp).toEqual(origin);
    expect(accepted).toEqual([{ offset: 10, text: "found" }]);
    const snapshot = registry.snapshot();
    expect(snapshot.evidence[0]).toMatchObject({
      source: { mcp: origin, wasContentFetched: true },
    });
    expect(snapshot.provenance[0]!.calls).toEqual([
      { callId: "c1", tool: "mcp" },
      { callId: "c2", tool: "mcp" },
      { callId: "c3", tool: "mcp" },
      { callId: "c4", tool: "mcp" },
    ]);
    expect(() =>
      registry.registerWebResult(
        { url: "https://example.com/a", title: "", snippet: "", rank: 1 },
        { callId: "c5", query: "q", fetch: true },
      ),
    ).toThrow(/capacity/);
  });
});
