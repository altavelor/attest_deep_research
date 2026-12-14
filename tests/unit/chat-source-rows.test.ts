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
} from "@core/chat/chatSourceRows";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ConversationSource } from "@core/chat/sourceRegistry";
import { retrieved, webSource } from "../support/factories";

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
  );
  expect(rows.map(({ key, kind, state, page }) => [key, kind, state, page?.evidenceId])).toEqual([
    ["source:quote", "web", "cited", "quote"],
    ["source:old", "web", "not-indexed", undefined],
    ["source:note", "markdown", "not-indexed", undefined],
    ["page:older-quote", "web", "found", "older-quote"],
    ["page:read", "web", "read", "read"],
    ["page:found", "web", "found", "found"],
    ["page:failed", "web", "failed", "failed"],
    ["page:historical-citation", "web", "cited", "historical-citation"],
  ]);
});

it.each([
  { fetched: false, state: "found" },
  { fetched: true, state: "not-indexed" },
])(
  "shows a source with no stored page and no citation as $state when fetched is $fetched",
  ({ fetched, state }) => {
    const searched = source("searched", "https://example.com/searched");
    const chunk = { source: { kind: "web", wasContentFetched: fetched } };
    searched.revisions[0]!.usages = [];
    searched.revisions[0]!.chunks = [chunk as ConversationSource["revisions"][0]["chunks"][0]];

    const [row] = joinChatSources({ sources: [searched] } as never, []);

    expect(row!.state).toBe(state);
  },
);

it("sorts each column in both directions, with sizes, dates and blank cells ordered correctly", () => {
  const rows: ChatSourceRow[] = [
    {
      key: "a",
      kind: "web",
      title: "Alpha",
      address: "https://z.example/",
      state: "found",
      page: page("a", { chars: 2 }),
      source: source("a", "https://z.example/", 8),
    },
    {
      key: "b",
      kind: "web",
      title: "Beta",
      address: "https://a.example/",
      state: "found",
      page: page("b", { chars: 11, fetchedAt: "2026-02-01T00:00:00Z" }),
    },
    {
      key: "c",
      kind: "web",
      title: "Gamma",
      address: "https://b.example/",
      state: "cited",
      page: page("c", { chars: 3, fetchedAt: "2026-03-01T00:00:00Z" }),
      source: source("c", "https://b.example/", 2),
    },
    { key: "d", kind: "pdf", title: "Delta", address: "report.pdf", state: "not-indexed" },
  ];
  const orders = [
    ["title", "abdc", "cdba"],
    ["site", "bcad", "acbd"],
    ["state", "cbad", "bacd"],
    ["size", "acbd", "bcad"],
    ["fetched", "abcd", "cbad"],
    ["citations", "bdca", "acbd"],
  ] as const;
  for (const [column, ascending, descending] of orders) {
    expect(
      sortChatSources(rows, column, "ascending")
        .map(({ key }) => key)
        .join(""),
      column,
    ).toBe(ascending);
    expect(
      sortChatSources(rows, column, "descending")
        .map(({ key }) => key)
        .join(""),
      column,
    ).toBe(descending);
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
