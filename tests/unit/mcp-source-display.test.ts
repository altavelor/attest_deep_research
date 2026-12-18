import { describe, expect, it } from "vitest";

import type { SourceReference } from "@core/model";
import {
  mcpLinkDestination,
  mcpSourceDisplay,
  mcpSourceOrigin,
  mcpSourceUrl,
  sourceLabel,
} from "@core/retrieval";
import { markdownSource, mcpWebSource, webSource } from "../support/factories";

describe("mcpSourceDisplay", () => {
  it("links a claimed address only when it is a public http(s) address without credentials", () => {
    const shown = (claimedUrl?: string, names = {}) => {
      const source = mcpWebSource({
        ...names,
        ...(claimedUrl === undefined ? {} : { claimedUrl }),
      });
      return { display: mcpSourceDisplay(source), label: sourceLabel(source) };
    };

    expect(shown("https://example.com/pricing#top")).toEqual({
      display: {
        label: "https://example.com/pricing",
        href: "https://example.com/pricing",
        serverName: "CRM",
      },
      label: "https://example.com/pricing",
    });
    for (const unsafe of [
      undefined,
      "javascript:alert(1)",
      "https://user:secret@example.com/",
      "http://127.0.0.1/admin",
      "not a url",
    ]) {
      expect(shown(unsafe)).toEqual({
        display: { label: "CRM › get_client", serverName: "CRM" },
        label: "CRM › get_client",
      });
    }
    expect(shown(undefined, { serverName: "C\u202ERM", tool: "get\u0000" }).display).toEqual({
      label: "C\\u202ERM › get\\u0000",
      serverName: "C\\u202ERM",
    });
  });
});

describe("mcpSourceOrigin", () => {
  it("reads the origin only from a web source whose stored fields have the right types", () => {
    const origin = {
      serverId: "mcp-1",
      serverName: "CRM",
      tool: "get",
      claimedUrl: "https://a.b/",
    };
    const corrupt = (mcp: unknown) => ({ ...mcpWebSource(), mcp }) as SourceReference;

    expect(mcpSourceOrigin(corrupt(origin))).toEqual(origin);
    expect(mcpSourceOrigin(corrupt({ ...origin, claimedUrl: undefined }))).toEqual({
      serverId: "mcp-1",
      serverName: "CRM",
      tool: "get",
    });
    for (const broken of [
      null,
      "CRM",
      { ...origin, serverId: 1 },
      { ...origin, serverName: 7 },
      { ...origin, tool: undefined },
      { ...origin, claimedUrl: 5 },
    ]) {
      expect(mcpSourceOrigin(corrupt(broken))).toBeUndefined();
    }
    expect(mcpSourceOrigin(webSource("https://example.com/"))).toBeUndefined();
    expect(mcpSourceOrigin({ ...markdownSource("a.md"), mcp: origin } as SourceReference)).toBe(
      undefined,
    );
    expect(mcpSourceUrl("mcp/a b", "ab12")).toBe("mcp://mcp%2Fa%20b/ab12");
  });
});

describe("mcpLinkDestination", () => {
  it("encodes every character that could end a link destination and keeps valid escapes", () => {
    expect(mcpLinkDestination("https://a.b/%zz%2F%2z%28`|<>(\\ )")).toBe(
      "https://a.b/%25zz%2F%252z%28%60%7C%3C%3E%28%5C%20%29",
    );
  });
});
