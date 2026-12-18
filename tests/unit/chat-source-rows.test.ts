import { expect, it } from "vitest";
import {
  chatSourceTags,
  compareBySourceUse,
  joinChatSources,
  matchesSourceFilter,
  sortChatSources,
  VAULT_SOURCE_FILTERS,
  WEB_SOURCE_FILTERS,
  type ChatSourceRow,
  type ChatSourceTags,
} from "@core/chat/chatSourceRows";
import { storedMcpOrigin, type ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ConversationSource } from "@core/chat/sourceRegistry";
import { mcpWebSource, retrieved, webSource } from "../support/factories";

function page(id: string, overrides: Partial<ChatWebPageRecord> = {}): ChatWebPageRecord {
  return {
    evidenceId: id,
    url: `https://example.com/${id}`,
    finalUrl: `https://example.com/${id}`,
    title: id,
    snippet: "",
    contentType: "text/plain",
    version: "plain",
    truncated: false,
    status: "found",
    state: "words-only",
    chars: 10,
    bytes: 10,
    chunks: 0,
    fetchedAt: "2026-01-01T00:00:00Z",
    usedAt: "2026-01-01T00:00:00Z",
    cited: false,
    ...overrides,
  };
}

function source(
  id: string,
  canonicalKey: string,
  cites = 0,
  kind: ConversationSource["identity"]["kind"] = "web",
): ConversationSource {
  return {
    id,
    title: id,
    identity: { canonicalKey, kind },
    revisions: [
      {
        id,
        status: "active",
        capturedAt: "2026-01-01T00:00:00Z",
        contentHash: id,
        chunks: [],
        usages: [
          { messageId: id, citationOffsets: Array.from({ length: cites }, (_, index) => index) },
        ],
      },
    ],
  };
}

it("joins canonical web addresses, keeps registry-only sources and lists every uncited page", () => {
  const rows = joinChatSources(
    {
      sources: [
        source("quote", "https://example.com/quote", 2),
        source("old", "https://example.com/old", 1),
        source("note", "Notes/Page.md", 1, "markdown"),
      ],
    },
    [
      page("older-quote", { url: "https://m.example.com/quote/" }),
      page("quote", {
        url: "https://www.example.com/quote/#section",
        fetchedAt: "2026-02-01T00:00:00Z",
      }),
      page("read", { status: "read" }),
      page("found"),
      page("failed", { state: "failed" }),
      page("historical-citation", { cited: true }),
    ],
    new Set(["read"]),
  );
  expect(
    rows.map(({ key, kind, tags, page }) => [
      key,
      kind,
      tags.use,
      tags.indexState ?? tags.storage.join(),
      page?.evidenceId,
    ]),
  ).toEqual([
    ["source:quote", "web", "cited", "words-only", "quote"],
    ["source:old", "web", "cited", "", undefined],
    ["source:note", "markdown", "cited", "", undefined],
    ["page:older-quote", "web", "loaded", "words-only", "older-quote"],
    ["page:read", "web", "read", "processing", "read"],
    ["page:found", "web", "loaded", "words-only", "found"],
    ["page:failed", "web", "failed", "", "failed"],
    ["page:historical-citation", "web", "cited", "words-only", "historical-citation"],
  ]);
});

it("lists an MCP source by its label and claimed address, never by its internal address", () => {
  const mcpRow = (id: string, claimedUrl?: string) => {
    const mcp = mcpWebSource({ serverId: id, ...(claimedUrl ? { claimedUrl } : {}) });
    const base = source(id, mcp.url);
    const revisions = [{ ...base.revisions[0]!, chunks: [retrieved(id, mcp, "Plan: 40.")] }];
    return joinChatSources({ sources: [{ ...base, revisions }] }, [])[0]!;
  };

  expect(mcpRow("mcp-1", "https://example.com/p#top")).toMatchObject({
    title: "https://example.com/p",
    address: "https://example.com/p",
    mcp: { label: "https://example.com/p", href: "https://example.com/p", serverName: "CRM" },
  });
  const unclaimed = mcpRow("mcp-2");
  expect(unclaimed).toMatchObject({ title: "CRM › get_client", address: "" });
  expect(unclaimed.mcp).toEqual({ label: "CRM › get_client", serverName: "CRM" });
});

it("lists a stored MCP page no source cites by the same label, with no address of its own", () => {
  const origin = { serverId: "crm", serverName: "CRM", tool: "get_client", embed: true };
  const row = (mcp?: Partial<typeof origin> & { claimedUrl?: string }) =>
    joinChatSources({ sources: [] }, [
      page("p", { url: "mcp://crm/abc", ...(mcp ? { mcp: { ...origin, ...mcp } } : {}) }),
    ])[0]!;

  expect(
    storedMcpOrigin({ ...origin, claimedUrl: "https://e.example/", extra: "x" } as typeof origin),
  ).toEqual({
    serverId: "crm",
    serverName: "CRM",
    tool: "get_client",
    claimedUrl: "https://e.example/",
  });
  expect(row()).toMatchObject({ title: "p", address: "mcp://crm/abc" });
  expect(row()).not.toHaveProperty("mcp");
  expect(row({})).toMatchObject({ title: "CRM › get_client", address: "" });
  expect(row({ claimedUrl: "https://example.com/p" })).toMatchObject({
    title: "https://example.com/p",
    address: "https://example.com/p",
    mcp: { serverName: "CRM" },
  });
});

function read(chunkIds: string[][]): ConversationSource {
  const base = source("note", "note", 0, "markdown");
  const revisions = chunkIds.map((ids, index) => ({
    ...base.revisions[0]!,
    id: `revision-${index}`,
    chunks: ids.map((id) => retrieved(id, webSource("https://example.com/a"), "text")),
  }));
  return { ...base, revisions };
}

it("sorts each column of both tabs in both directions, with blank cells last", () => {
  const web = (key: string, title: string, address: string, use: ChatSourceTags["use"]) => ({
    key,
    title,
    address,
    kind: "web" as const,
    tags: { storage: ["web-index" as const], use },
  });
  const rows: ChatSourceRow[] = [
    {
      ...web("a", "Alpha", "https://z.example/", "found"),
      page: page("a", { chars: 2 }),
      source: source("a", "https://z.example/", 8),
    },
    {
      ...web("b", "Beta", "https://a.example/", "found"),
      page: page("b", { chars: 11, fetchedAt: "2026-02-01T00:00:00Z" }),
    },
    {
      ...web("c", "Gamma", "https://b.example/", "cited"),
      page: page("c", { chars: 3, fetchedAt: "2026-03-01T00:00:00Z" }),
      source: source("c", "https://b.example/", 2),
    },
    {
      key: "d",
      kind: "pdf",
      title: "Delta",
      address: "report.pdf",
      tags: { storage: [], use: "read" },
    },
  ];
  const note = (key: string, address: string, chunks: string[][], modifiedAt?: number) => ({
    key,
    title: key,
    address,
    kind: "markdown" as const,
    tags: { storage: [], use: "read" as const },
    source: read(chunks),
    ...(modifiedAt ? { modifiedAt } : {}),
  });
  const notes: ChatSourceRow[] = [
    note("e", "b/e.md", [["1"], ["1"], ["1"]], 20),
    note("f", "a/deep/f.md", [["1", "2"]], 10),
    note("g", "g.md", []),
  ];
  const orders = [
    [rows, "title", "abdc", "cdba"],
    [rows, "site", "bcad", "acbd"],
    [rows, "tags", "cdba", "badc"],
    [rows, "size", "acbd", "bcad"],
    [rows, "fetched", "abcd", "cbad"],
    [rows, "citations", "bdca", "acbd"],
    [notes, "folder", "feg", "efg"],
    [notes, "fragments", "gef", "feg"],
    [notes, "modified", "feg", "efg"],
  ] as const;
  for (const [listed, column, ascending, descending] of orders) {
    for (const [direction, expected] of [
      ["ascending", ascending],
      ["descending", descending],
    ] as const) {
      expect(
        sortChatSources(listed, column, direction)
          .map(({ key }) => key)
          .join(""),
        `${column} ${direction}`,
      ).toBe(expected);
    }
  }
  expect(rows.map(({ key }) => key)).toEqual(["a", "b", "c", "d"]);
});

function webSourceRead(fetched: boolean, marks: Partial<ConversationSource> = {}, cites?: number) {
  const chunk = retrieved("web", { ...webSource("https://example.com/a") }, "text");
  const chunks = [{ ...chunk, source: { ...chunk.source, wasContentFetched: fetched } }];
  const base = source("web", "https://example.com/a");
  const usages = cites === undefined ? [] : base.revisions[0]!.usages;
  return { ...base, revisions: [{ ...base.revisions[0]!, chunks, usages }], ...marks };
}

it("tags where a source is kept and what the model did with it", () => {
  const vaultNote = { ...source("note", "N.md", 0, "markdown"), readFromVaultIndex: true as const };
  vaultNote.revisions = [{ ...vaultNote.revisions[0]!, usages: [] }];
  const cases = [
    chatSourceTags(undefined, webSourceRead(true, { readDirectly: true })),
    chatSourceTags(page("a"), webSourceRead(true, { readDirectly: true })),
    chatSourceTags(undefined, webSourceRead(false)),
    chatSourceTags(undefined, webSourceRead(true)),
    chatSourceTags(page("a", { state: "indexed" }), webSourceRead(false)),
    chatSourceTags(page("a", { state: "indexed", status: "read" })),
    chatSourceTags(page("a", { cited: true }), undefined, true),
    chatSourceTags(page("a", { state: "failed" }), webSourceRead(false)),
    chatSourceTags(page("a", { state: "failed" }), webSourceRead(true)),
    chatSourceTags(undefined, webSourceRead(false, {}, 1)),
    chatSourceTags(undefined, vaultNote),
  ];

  expect(cases).toEqual([
    { storage: ["direct"], use: "read" },
    { storage: ["web-index", "direct"], use: "read", indexState: "words-only" },
    { storage: [], use: "found" },
    { storage: [], use: "read" },
    { storage: ["web-index"], use: "loaded" },
    { storage: ["web-index"], use: "read" },
    { storage: ["web-index"], use: "cited", indexState: "processing" },
    { storage: [], use: "failed" },
    { storage: [], use: "read" },
    { storage: [], use: "cited" },
    { storage: ["vault-index"], use: "read" },
  ]);
});

it("files tags under the filters of each tab and orders them by use, indexed first", () => {
  const tags = {
    loaded: { storage: ["web-index"], use: "loaded" },
    read: { storage: ["direct"], use: "read" },
    indexedRead: { storage: ["vault-index"], use: "read" },
    cited: { storage: [], use: "cited" },
    failed: { storage: [], use: "failed" },
    found: { storage: [], use: "found" },
  } satisfies Record<string, ReturnType<typeof chatSourceTags>>;
  const listed = (filters: typeof WEB_SOURCE_FILTERS | typeof VAULT_SOURCE_FILTERS) =>
    Object.fromEntries(
      filters.map((filter) => [
        filter,
        Object.entries(tags)
          .filter(([, value]) => matchesSourceFilter(value, filter))
          .map(([name]) => name),
      ]),
    );

  expect(listed(WEB_SOURCE_FILTERS)).toEqual({
    all: Object.keys(tags),
    "in-index": ["loaded"],
    direct: ["read"],
    found: ["found"],
    cited: ["cited"],
  });
  expect(listed(VAULT_SOURCE_FILTERS)).toEqual({
    all: Object.keys(tags),
    "from-index": ["indexedRead"],
    direct: ["read"],
    cited: ["cited"],
  });
  expect(Object.values(tags).sort(compareBySourceUse)).toEqual([
    tags.cited,
    tags.indexedRead,
    tags.read,
    tags.loaded,
    tags.found,
    tags.failed,
  ]);
});
