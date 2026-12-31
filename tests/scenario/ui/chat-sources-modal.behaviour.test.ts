// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, TFile, takeNotices } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import type { ChatWebPages, WebPageFetchResult } from "@application/ports";
import { refreshChatWebPage } from "@application/web";
import { ChatPageReader } from "@apps/obsidian/ui/chat/sources/ChatPageReader";
import { eventually, settle } from "../../support/async";
import { page } from "../../support/chatWebPages";
import { mcpWebSource } from "../../support/factories";
import { deferred } from "../../support/subAgentSessions";
import { fakeChatWebPages } from "../../support/chatWebPagesFake";
import { createTranslator } from "@adapters/i18n";
import {
  CHAT_SOURCE_RENDER_BATCH,
  CHAT_SOURCE_USAGE_RENDER_BATCH,
  ChatSourcesModal,
  MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
  buildBoundedSearchText,
  buildChatSourceSearchProjection,
} from "@apps/obsidian/ui/chat/sources/ChatSourcesModal";
import type { ConversationSource, ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { ChatSourcesStatus } from "@apps/obsidian/ui/chat/sources/chatSourcesStatus";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";

const registry: ConversationSourceRegistry = {
  sources: [
    {
      id: "source-1",
      identity: { kind: "web", canonicalKey: "https://example.com/alpha" },
      title: "Alpha source",
      revisions: [
        {
          id: "source-1:revision-1",
          contentHash: "hash",
          capturedAt: "2026-08-21T00:00:00.000Z",
          status: "active",
          usages: [{ messageId: "message-1", citationOffsets: [7] }],
          chunks: [
            {
              id: "chunk-1",
              text: "Distinctive astronomy evidence",
              contentHash: "hash",
              score: 1,
              source: {
                id: "web-1",
                kind: "web",
                title: "Alpha source",
                url: "https://example.com/alpha",
                snippet: "",
                retrievedAt: "2026-08-21T00:00:00.000Z",
                wasContentFetched: true,
              },
            },
          ],
        },
      ],
    },
  ],
};

beforeEach(installObsidianDomHelpers);
afterEach(() => {
  vi.useRealTimers();
  resetDom();
});

describe("ChatSourcesModal", () => {
  it("stops reading search parts as soon as the bounded projection is full", () => {
    const consumed: string[] = [];
    function* parts(): Generator<string> {
      consumed.push("first");
      yield "a".repeat(MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION);
      consumed.push("second");
      throw new Error("The extractor read beyond its character budget");
    }

    expect(buildBoundedSearchText(parts(), MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION)).toHaveLength(
      MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
    );
    expect(consumed).toEqual(["first"]);
  });

  it("indexes a later chunk when an earlier chunk is larger than the search budget", () => {
    const laterChunkRegistry: ConversationSourceRegistry = {
      sources: [
        {
          ...registry.sources[0],
          title: `Oversized title ${"t".repeat(MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION * 2)}`,
          identity: {
            ...registry.sources[0].identity,
            canonicalKey: `https://distinctive.example/archive/${"k".repeat(
              MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION * 2,
            )}`,
          },
          revisions: [
            {
              ...registry.sources[0].revisions[0],
              chunks: [
                {
                  ...registry.sources[0].revisions[0].chunks[0],
                  id: "chunk:first",
                  text: "x".repeat(MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION * 2),
                },
                {
                  ...registry.sources[0].revisions[0].chunks[0],
                  id: "chunk:later",
                  text: "late-needle appears here",
                },
              ],
            },
          ],
        },
      ],
    };

    const projection = buildChatSourceSearchProjection(laterChunkRegistry);

    expect(projection[0].searchText).toContain("oversized title");
    expect(projection[0].searchText).toContain("https://distinctive.example/archive/");
    expect(projection[0].searchText).toContain("source-1:revision-1");
    expect(projection[0].searchText).toContain("late-needle");
    expect(projection[0].searchText.length).toBeLessThanOrEqual(
      MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
    );

    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      laterChunkRegistry,
      createTranslator("en").t,
      () => "ltr",
      { targetRevisionId: "source-1:revision-1", onNavigateMessage: vi.fn(), onOpenChunk: vi.fn() },
    );
    modal.open();
    expect(
      modal.contentEl.querySelector<HTMLDetailsElement>(
        ".attest-chat-sources-modal__source > summary",
      )!.textContent!.length,
    ).toBeLessThan(200);
    expect(
      modal.contentEl.querySelector<HTMLElement>(".attest-chat-sources-modal__identity")!
        .textContent!.length,
    ).toBeLessThanOrEqual(240);
  });

  it("bounds initial projection work and cancels scheduled scans on close", () => {
    vi.useFakeTimers();
    let evidenceReads = 0;
    const largeRegistry: ConversationSourceRegistry = {
      sources: Array.from({ length: 500 }, (_, index) => {
        const chunk = {
          ...registry.sources[0].revisions[0].chunks[0],
          id: `chunk-${index}`,
        };
        Object.defineProperty(chunk, "text", {
          enumerable: true,
          get() {
            evidenceReads += 1;
            return `evidence-${index}`;
          },
        });
        return {
          ...registry.sources[0],
          id: `source-${index + 1}`,
          revisions: [
            {
              ...registry.sources[0].revisions[0],
              id: `source-${index + 1}:revision-1`,
              chunks: [chunk],
            },
          ],
        };
      }),
    };
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      largeRegistry,
      createTranslator("en").t,
      () => "ltr",
      { onNavigateMessage: vi.fn(), onOpenChunk: vi.fn() },
    );

    modal.open();
    expect(evidenceReads).toBe(CHAT_SOURCE_RENDER_BATCH);
    expect(modal.contentEl.querySelectorAll("[data-revision-id]")).toHaveLength(
      CHAT_SOURCE_RENDER_BATCH,
    );

    const search = modal.contentEl.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "absent-topic";
    search.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(150);
    const readsBeforeClose = evidenceReads;
    expect(readsBeforeClose).toBeLessThanOrEqual(CHAT_SOURCE_RENDER_BATCH * 2);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    search.value = "evidence-499";
    search.dispatchEvent(new Event("input"));
    expect(vi.getTimerCount()).toBe(1);
    modal.close();
    vi.runAllTimers();
    expect(evidenceReads).toBe(readsBeforeClose);
  });

  it("renders and searches the hierarchy, focuses a revision, and navigates to its message", () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      registry,
      createTranslator("en").t,
      () => "rtl",
      {
        targetRevisionId: "source-1:revision-1",
        onNavigateMessage: navigate,
        onOpenChunk: vi.fn(),
      },
    );
    modal.open();

    expect(modal.modalEl.getAttribute("dir")).toBe("rtl");
    expect(
      modal.contentEl.querySelector<HTMLDetailsElement>('[data-revision-id="source-1:revision-1"]')
        ?.open,
    ).toBe(true);
    expect(document.activeElement?.getAttribute("data-revision-id")).toBe("source-1:revision-1");
    modal.contentEl
      .querySelector<HTMLButtonElement>(".attest-chat-sources-modal__usages button")
      ?.click();
    expect(navigate).toHaveBeenCalledWith("message-1");

    modal.open();
    const search = modal.contentEl.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "no-match";
    search.dispatchEvent(new Event("input"));
    vi.runAllTimers();
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__source")).toBeNull();
  });

  it("opens the underlying source of a revision from the modal", () => {
    const openChunk = vi.fn();
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      registry,
      createTranslator("en").t,
      () => "ltr",
      {
        targetRevisionId: "source-1:revision-1",
        onNavigateMessage: vi.fn(),
        onOpenChunk: openChunk,
      },
    );
    modal.open();

    modal.contentEl
      .querySelector<HTMLButtonElement>(".attest-chat-sources-modal__open-source")!
      .click();

    expect(openChunk).toHaveBeenCalledWith(registry.sources[0].revisions[0].chunks[0]);
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__identity")).not.toBeNull();
  });

  it("renders local source identities as internal links that open the file", () => {
    const localChunk = {
      ...registry.sources[0].revisions[0].chunks[0],
      source: {
        id: "markdown-1",
        kind: "markdown" as const,
        title: "Mobile note",
        path: "Notes/Mobile.md",
        headingPath: ["Support"],
      },
    };
    const localRegistry: ConversationSourceRegistry = {
      sources: [
        {
          ...registry.sources[0],
          identity: { kind: "markdown", canonicalKey: "Notes/Mobile.md" },
          title: "Mobile note",
          revisions: [{ ...registry.sources[0].revisions[0], chunks: [localChunk] }],
        },
      ],
    };
    const openChunk = vi.fn();
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      localRegistry,
      createTranslator("en").t,
      () => "ltr",
      {
        targetRevisionId: "source-1:revision-1",
        onNavigateMessage: vi.fn(),
        onOpenChunk: openChunk,
      },
    );

    modal.open();

    const link = modal.contentEl.querySelector<HTMLAnchorElement>(
      ".attest-chat-sources-modal__identity a",
    );
    expect(link?.textContent).toBe("Notes/Mobile.md");
    expect(link?.getAttribute("href")).toBe("Notes/Mobile.md");
    expect(link?.getAttribute("data-href")).toBe("Notes/Mobile.md");
    expect(link?.classList.contains("internal-link")).toBe(true);

    link?.click();

    expect(openChunk).toHaveBeenCalledWith(localChunk);
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__identity a")).not.toBeNull();

    modal.contentEl
      .querySelector<HTMLButtonElement>(".attest-chat-sources-modal__open-source")!
      .click();

    expect(openChunk).toHaveBeenCalledTimes(2);
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__identity a")).not.toBeNull();
  });

  it("shows a file from disk by its name with a computer icon and nothing to open", async () => {
    const path = "attest-file:one/Report.pdf";
    const disk: ConversationSourceRegistry = {
      sources: [
        {
          ...registry.sources[0],
          identity: { kind: "pdf", canonicalKey: path },
          title: "Report.pdf p. 1",
          revisions: [
            {
              ...registry.sources[0].revisions[0],
              chunks: [
                {
                  ...registry.sources[0].revisions[0].chunks[0],
                  source: { id: "pdf-1", kind: "pdf", title: "Report.pdf", path, pageNumber: 1 },
                },
              ],
            },
          ],
        },
      ],
    };
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      disk,
      createTranslator("en").t,
      () => "ltr",
      {
        targetRevisionId: "source-1:revision-1",
        onNavigateMessage: vi.fn(),
        onOpenChunk: vi.fn(),
      },
    );
    modal.open();

    const identity = modal.contentEl.querySelector(".attest-chat-sources-modal__identity")!;
    expect(identity.textContent).toBe("Report.pdf");
    expect(identity.querySelector("a")).toBeNull();
    expect(identity.querySelector('[data-icon="monitor"]')).not.toBeNull();
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__open-source")).toBeNull();
    expect(modal.contentEl.textContent).not.toContain("attest-file:");
    modal.close();

    const indexed = await openIndex(fakeChatWebPages(), undefined, undefined, { sources: disk });
    button(indexed.contentEl, "Vault · 1").click();
    expect(rowTitles(indexed)).toEqual(["Report.pdf p. 1"]);
    expect(shownTexts(indexed, "td.attest-chat-index__folder")).toEqual([""]);
    expect(indexed.contentEl.querySelector('td [data-icon="monitor"]')).not.toBeNull();
  });

  it("renders web source identities as links opened in the default browser", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      registry,
      createTranslator("en").t,
      () => "ltr",
      { onNavigateMessage: vi.fn(), onOpenChunk: vi.fn() },
    );

    modal.open();

    const link = modal.contentEl.querySelector<HTMLAnchorElement>(
      ".attest-chat-sources-modal__identity a",
    );
    expect(link?.textContent).toBe(registry.sources[0].identity.canonicalKey);
    expect(link?.href).toBe(registry.sources[0].identity.canonicalKey);
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toBe("noopener noreferrer");

    link?.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("keeps an unsafe web source identity as text", () => {
    const unsafeRegistry: ConversationSourceRegistry = {
      sources: [
        {
          ...registry.sources[0],
          identity: { kind: "web", canonicalKey: "javascript:alert(1)" },
        },
      ],
    };
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      unsafeRegistry,
      createTranslator("en").t,
      () => "ltr",
      { onNavigateMessage: vi.fn(), onOpenChunk: vi.fn() },
    );

    modal.open();

    const identity = modal.contentEl.querySelector<HTMLElement>(
      ".attest-chat-sources-modal__identity",
    );
    expect(identity?.textContent).toBe("javascript:alert(1)");
    expect(identity?.querySelector("a")).toBeNull();
  });

  it("names an MCP source by its server and offers to open it only at a claimed address", () => {
    const onOpenChunk = vi.fn();
    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      mcpRegistry,
      createTranslator("en").t,
      () => "ltr",
      { onNavigateMessage: vi.fn(), onOpenChunk },
    );

    modal.open();

    const identities = [
      ...modal.contentEl.querySelectorAll(".attest-chat-sources-modal__identity"),
    ];
    expect(identities.map((node) => node.textContent)).toEqual([
      "https://example.com/p",
      "CRM › lookup",
    ]);
    expect(identities.map((node) => node.querySelector("a")?.href)).toEqual([
      "https://example.com/p",
      undefined,
    ]);
    expect(modal.contentEl.textContent).toContain("According to CRM; address not verified");
    expect(modal.contentEl.textContent).not.toContain("mcp://");
    for (const revision of modal.contentEl.querySelectorAll<HTMLDetailsElement>(
      "details[data-revision-id]",
    )) {
      revision.open = true;
      revision.dispatchEvent(new Event("toggle"));
    }
    const openButtons = modal.contentEl.querySelectorAll(".attest-chat-sources-modal__open-source");
    expect(openButtons).toHaveLength(1);
  });

  it("bounds projection work and incrementally renders a large registry after debounced search", () => {
    vi.useFakeTimers();
    const largeRegistry: ConversationSourceRegistry = {
      sources: Array.from({ length: 125 }, (_, index) => ({
        id: `source-${index + 1}`,
        identity: { kind: "web" as const, canonicalKey: `https://example.com/${index + 1}` },
        title: `Source ${index + 1}`,
        revisions: [
          {
            id: `source-${index + 1}:revision-1`,
            contentHash: `hash-${index + 1}`,
            capturedAt: "2026-08-21T00:00:00.000Z",
            status: "active" as const,
            usages:
              index === 0
                ? Array.from({ length: 200 }, (_, usageIndex) => ({
                    messageId: `message-${usageIndex + 1}`,
                    citationOffsets: [usageIndex],
                  }))
                : [],
            chunks: [
              {
                id: `chunk-${index + 1}`,
                text: `${"bounded ".repeat(2_000)} unique-${index + 1}`,
                contentHash: `hash-${index + 1}`,
                score: 1,
                source: {
                  id: `web-${index + 1}`,
                  kind: "web" as const,
                  title: `Source ${index + 1}`,
                  url: `https://example.com/${index + 1}`,
                  snippet: "",
                  retrievedAt: "2026-08-21T00:00:00.000Z",
                  wasContentFetched: true,
                },
              },
            ],
          },
        ],
      })),
    };
    const projection = buildChatSourceSearchProjection(largeRegistry);
    expect(Math.max(...projection.map((entry) => entry.searchText.length))).toBeLessThanOrEqual(
      MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
    );

    const modal = new ChatSourcesModal(
      new App() as unknown as ObsidianApp,
      largeRegistry,
      createTranslator("en").t,
      () => "ltr",
      { targetRevisionId: "source-1:revision-1", onNavigateMessage: vi.fn(), onOpenChunk: vi.fn() },
    );
    modal.open();
    expect(modal.contentEl.querySelectorAll("[data-revision-id]")).toHaveLength(
      CHAT_SOURCE_RENDER_BATCH,
    );
    expect(modal.contentEl.querySelector(".attest-chat-sources-modal__load-more")).not.toBeNull();
    expect(
      modal.contentEl.querySelectorAll(".attest-chat-sources-modal__usages button"),
    ).toHaveLength(CHAT_SOURCE_USAGE_RENDER_BATCH + 1);

    const search = modal.contentEl.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "source 125";
    search.dispatchEvent(new Event("input"));
    expect(modal.contentEl.querySelectorAll("[data-revision-id]")).toHaveLength(
      CHAT_SOURCE_RENDER_BATCH,
    );
    vi.runAllTimers();
    expect(modal.contentEl.querySelectorAll("[data-revision-id]")).toHaveLength(1);
    expect(
      modal.contentEl.querySelector("[data-revision-id='source-125:revision-1']"),
    ).not.toBeNull();
  });
});

function mcpSource(id: string, source: ReturnType<typeof mcpWebSource>): ConversationSource {
  return {
    id,
    identity: { kind: "web", canonicalKey: source.url },
    title: `Stored title ${id}`,
    revisions: [
      {
        id: `${id}:revision-1`,
        contentHash: "hash",
        capturedAt: "2026-08-21T00:00:00.000Z",
        status: "active",
        usages: [],
        chunks: [{ id, text: "Plan: 40.", contentHash: "hash", score: 1, source }],
      },
    ],
  };
}

const mcpRegistry: ConversationSourceRegistry = {
  sources: [
    mcpSource("source-8", mcpWebSource({ claimedUrl: "https://example.com/p#top" })),
    mcpSource("source-9", mcpWebSource({ serverId: "mcp-9", tool: "lookup" })),
  ],
};

const indexT = createTranslator("en").t;
const alphaUrl = registry.sources[0].identity.canonicalKey;

const webOn: ChatSourcesStatus = {
  web: { kind: "on", model: "embed-model" },
  vault: { searched: true, indexName: "Main" },
};

function cited(
  id: string,
  kind: "web" | "markdown",
  key: string,
  marks: Partial<ConversationSource> = {},
  cites = true,
): ConversationSource {
  const [revision] = registry.sources[0].revisions;
  const [chunk] = revision.chunks;
  const local = { id, kind: "markdown" as const, title: id, path: key, headingPath: [] };
  return {
    id,
    identity: { kind, canonicalKey: key },
    title: id,
    revisions: [
      {
        ...revision,
        id: `${id}:revision-1`,
        usages: cites ? revision.usages : [],
        chunks: kind === "web" ? revision.chunks : [{ ...chunk, id, source: local }],
      },
    ],
    ...marks,
  };
}

const mixed: ConversationSourceRegistry = {
  sources: [
    registry.sources[0],
    cited("Economy page", "web", "https://example.com/economy", { readDirectly: true }, false),
    cited("Found note", "markdown", "Notes/Found.md", { readFromVaultIndex: true }, false),
    cited("Attached note", "markdown", "Top.md", { readDirectly: true }),
  ],
};

async function openIndex(
  pages: ChatWebPages,
  reader?: Pick<ChatPageReader, "readAgain">,
  targetRevisionId?: string,
  {
    sources = registry,
    status = () => webOn,
    app = new App(),
  }: {
    sources?: ConversationSourceRegistry;
    status?: () => ChatSourcesStatus;
    app?: App;
  } = {},
): Promise<ChatSourcesModal> {
  const modal = new ChatSourcesModal(app as unknown as ObsidianApp, sources, indexT, () => "ltr", {
    pages,
    reader,
    status,
    limitMb: 120,
    targetRevisionId,
    onNavigateMessage: vi.fn(),
    onOpenChunk: vi.fn(),
  });
  modal.open();
  await settle(3);
  return modal;
}

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const result = [...root.querySelectorAll("button")].find(
    (node) =>
      !node.closest("[hidden]") &&
      (node.getAttribute("aria-label") === label || node.textContent?.trim() === label),
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}

function shownTexts(modal: ChatSourcesModal, selector: string): string[] {
  return [...modal.contentEl.querySelectorAll<HTMLElement>(selector)]
    .filter((node) => !node.closest("[hidden]"))
    .map((node) => node.textContent ?? "");
}

function rowTitles(modal: ChatSourcesModal): string[] {
  return shownTexts(modal, ".attest-chat-index__ellipsis");
}

function rowTags(modal: ChatSourcesModal): Record<string, string> {
  const lists = [...modal.contentEl.querySelectorAll("tr .attest-chat-index__tag-list")].filter(
    (list) => !list.closest("[hidden]"),
  );
  const titles = rowTitles(modal);
  return Object.fromEntries(
    lists.map((list, index) => [
      titles[index],
      [...list.querySelectorAll("span")].map((span) => span.textContent).join(" | "),
    ]),
  );
}

describe("ChatSourcesModal with a page index", () => {
  it("splits web and vault sources into tabs and tags how each was kept and used", async () => {
    const pages = fakeChatWebPages();
    await pages.save(page("busy", { title: "Busy page" }));
    await pages.save(page("idle", { title: "Zeta article" }));
    const settleJobs = pages.settle.bind(pages);
    vi.spyOn(pages, "settle").mockImplementation(async (options) =>
      options.evidenceIds?.includes("busy") ? { pending: 1 } : settleJobs(options),
    );
    const app = new App();
    const mtime = Date.UTC(2026, 2, 15);
    app.vault.setFiles([new TFile("Notes/Found.md", { mtime })]);
    const modal = await openIndex(pages, undefined, "source-1:revision-1", { sources: mixed, app });

    expect(shownTexts(modal, '[role="tab"]')).toEqual(["Web · 4", "Vault · 2"]);
    expect(modal.contentEl.querySelector('[aria-selected="true"]')?.textContent).toBe("Web · 4");
    expect(document.activeElement?.getAttribute("data-revision-id")).toBe("source-1:revision-1");
    expect(modal.contentEl.querySelector("progress")?.getAttribute("max")).toBe("120");
    expect(modal.contentEl.textContent).toContain("MB of 120");
    expect(rowTags(modal)).toEqual({
      "Alpha source": "Cited",
      "Economy page": "Direct | Read",
      "Busy page": "External sources index · processing | Loaded",
      "Zeta article": "External sources index · words only | Loaded",
    });

    const title = button(modal.contentEl, "Sort by Title");
    title.click();
    expect(rowTitles(modal)).toEqual(["Alpha source", "Busy page", "Economy page", "Zeta article"]);
    expect(title.parentElement?.getAttribute("aria-sort")).toBe("ascending");
    expect(
      modal.contentEl
        .querySelector('[data-revision-id="source-1:revision-1"]')
        ?.hasAttribute("open"),
    ).toBe(true);
    title.click();
    expect(rowTitles(modal)).toEqual(["Zeta article", "Economy page", "Busy page", "Alpha source"]);
    expect(title.parentElement?.getAttribute("aria-sort")).toBe("descending");
    button(modal.contentEl, "Read directly · 1").click();
    expect(rowTitles(modal)).toEqual(["Economy page"]);
    button(modal.contentEl, "In external sources index · 2").click();
    expect(rowTitles(modal)).toEqual(["Zeta article", "Busy page"]);

    button(modal.contentEl, "Vault · 2").click();
    expect(rowTags(modal)).toEqual({
      "Attached note": "Direct | Cited",
      "Found note": "Vault index | Read",
    });
    expect(shownTexts(modal, "td.attest-chat-index__folder")).toEqual(["", "Notes"]);
    expect(shownTexts(modal, "td.attest-chat-index__fragments")).toEqual(["1", "1"]);
    expect(shownTexts(modal, "td.attest-chat-index__modified")).toEqual([
      "",
      new Date(mtime).toLocaleDateString(),
    ]);
    button(modal.contentEl, "From vault index · 1").click();
    expect(rowTitles(modal)).toEqual(["Found note"]);
    expect(shownTexts(modal, ".attest-chat-index__pick input")).toEqual([]);
  });

  it("lists an MCP source by its claimed address or server and tool, with its server named and no page to load", async () => {
    const reader = { readAgain: vi.fn() };
    const pages = fakeChatWebPages();
    await pages.save({
      evidenceId: "web:stored-mcp",
      url: "mcp://crm-3/stored",
      finalUrl: "mcp://crm-3/stored",
      title: "Saved result",
      snippet: "",
      contentType: "text/plain",
      version: "v",
      truncated: false,
      status: "read",
      mcp: { serverId: "crm-3", serverName: "CRM", tool: "dump", embed: false },
      text: "Saved text.",
    });
    const modal = await openIndex(pages, reader, undefined, { sources: mcpRegistry });

    expect(rowTitles(modal)).toEqual(["CRM › dump", "https://example.com/p", "CRM › lookup"]);
    const details = (index: number) => {
      modal.contentEl.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")[index].click();
      const panel = modal.contentEl.querySelector<HTMLElement>(".attest-chat-index__details-row")!;
      return {
        identity: panel.querySelector(".attest-chat-sources-modal__identity")?.textContent,
        href: panel.querySelector("a")?.getAttribute("href"),
        note: panel.querySelector(".attest-chat-index__status")?.textContent,
        text: modal.contentEl.textContent,
      };
    };
    const claimed = details(1);
    expect(claimed).toMatchObject({
      identity: "https://example.com/p",
      href: "https://example.com/p",
      note: "According to CRM; address not verified",
    });
    expect(() => button(modal.contentEl, "Load into index")).toThrow();
    const unclaimed = details(2);
    expect(unclaimed).toMatchObject({
      identity: "CRM › lookup",
      href: undefined,
      note: "According to CRM",
    });
    expect(`${claimed.text}${unclaimed.text}`).not.toContain("Page text is unavailable");
    const stored = details(0);
    expect(stored).toMatchObject({ identity: "CRM › dump", note: "According to CRM" });
    expect(stored.text).toContain("Show text");
    expect(modal.contentEl.textContent).not.toContain("mcp://");

    modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
    button(modal.contentEl, "Load into index").click();
    await settle(3);
    expect(reader.readAgain).not.toHaveBeenCalled();
  });

  it("clears the filter, the search, the selection and the expanded row on a tab switch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pages = fakeChatWebPages();
    await pages.save(page("alpha", { url: alphaUrl, finalUrl: alphaUrl }));
    const modal = await openIndex(pages, undefined, "Found note:revision-1", { sources: mixed });
    const expanded = () => shownTexts(modal, 'button[aria-expanded="true"]');
    const search = () =>
      [...modal.contentEl.querySelectorAll<HTMLInputElement>("input[type=search]")].find(
        (input) => !input.closest("[hidden]"),
      )!;
    expect(modal.contentEl.querySelector('[aria-selected="true"]')?.textContent).toBe("Vault · 2");
    expect(expanded()).toEqual(["▾Found note"]);
    expect(shownTexts(modal, ".attest-chat-index__storage-words")).toEqual(["In the vault index"]);

    button(modal.contentEl, "Web · 2").click();
    button(modal.contentEl, "In external sources index · 1").click();
    search().value = "al";
    search().dispatchEvent(new Event("input"));
    await vi.runAllTimersAsync();
    modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
    button(modal.contentEl, "Remove from index").click();
    button(modal.contentEl, "Sort by Title").click();
    modal.contentEl
      .querySelector<HTMLButtonElement>(".attest-chat-index__row .attest-chat-index__title button")!
      .click();
    expect(expanded()).toHaveLength(1);

    button(modal.contentEl, "Vault · 2").click();
    expect(expanded()).toEqual([]);
    button(modal.contentEl, "Web · 2").click();
    expect(expanded()).toEqual([]);
    expect(search().value).toBe("");
    expect(rowTitles(modal)).toEqual(["Alpha source", "Economy page"]);
    expect(button(modal.contentEl, "All · 2").getAttribute("aria-pressed")).toBe("true");
    expect(shownTexts(modal, ".attest-chat-index__selection")).toEqual([]);
    expect(shownTexts(modal, ".attest-chat-index__confirmation")).toEqual([]);
  });

  it("keeps the registry listed and reports the failure when the pages cannot be read", async () => {
    takeNotices();
    const pages = fakeChatWebPages();
    vi.spyOn(pages, "list").mockRejectedValue(new Error("unreadable"));
    const modal = await openIndex(pages);

    expect(rowTitles(modal)).toEqual(["Alpha source"]);
    expect(takeNotices().map(({ message }) => message)).toEqual([
      "The chat index could not be accessed.",
    ]);

    const empty = await openIndex(pages, undefined, undefined, { sources: { sources: [] } });
    expect(empty.contentEl.textContent).toContain("The chat index could not be accessed.");
    expect(empty.contentEl.textContent).not.toContain("No web sources yet.");
  });

  it("drops the removed pages when the list cannot be read again after a removal", async () => {
    const pages = fakeChatWebPages();
    await pages.save(page("gone", { title: "Removed article" }));
    const modal = await openIndex(pages);
    vi.spyOn(pages, "list").mockRejectedValueOnce(new Error("unreadable"));
    button(modal.contentEl, "In external sources index · 1").click();
    modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
    button(modal.contentEl, "Remove from index").click();
    button(modal.contentEl, "Remove").click();
    await settle(3);

    button(modal.contentEl, "All · 1").click();
    expect(rowTitles(modal)).toEqual(["Alpha source"]);
    expect(button(modal.contentEl, "Clear this chat's external sources index").disabled).toBe(
      false,
    );
  });

  it("counts stored pages to clear, and still clears an index that holds only failures", async () => {
    const pages = fakeChatWebPages();
    await pages.save(page("kept"));
    (await pages.save(page("broken")))!.state = "failed";
    const modal = await openIndex(pages);
    const clear = () => button(modal.contentEl, "Clear this chat's external sources index");
    const question = () =>
      modal.contentEl.querySelector(".attest-chat-index__confirmation strong")?.textContent;
    clear().click();
    expect(question()).toBe("Remove all pages from the index (1)?");
    button(modal.contentEl, "Cancel").click();

    await pages.remove("kept");
    const failuresOnly = await openIndex(pages);
    expect(failuresOnly.contentEl.textContent).toContain("0 pages ·");
    button(failuresOnly.contentEl, "Clear this chat's external sources index").click();
    expect(
      failuresOnly.contentEl.querySelector(".attest-chat-index__confirmation strong")?.textContent,
    ).toBe("Remove all pages from the index (1)?");
  });

  it("follows the chat's status and offers no loading while the web index is off", async () => {
    let status = webOn;
    const pages = fakeChatWebPages();
    await pages.save(page("alpha", { url: alphaUrl, finalUrl: alphaUrl }));
    const readAgain = vi.fn();
    const search = vi.spyOn(pages, "search");
    const modal = await openIndex(pages, { readAgain }, "source-1:revision-1", {
      status: () => status,
    });
    const lines = () =>
      [...modal.contentEl.querySelectorAll<HTMLElement>(".attest-chat-index__mode")].map((line) => [
        line.textContent,
        line.getAttribute("data-tone"),
      ]);
    expect(lines()).toEqual([
      ["External sources index: on · embed-model", "on"],
      ["Vault search: on for this chat · index “Main”", "on"],
    ]);
    expect(button(modal.contentEl, "Load again")).toBeDefined();

    const shown = [{ kind: "economy" }, { kind: "instant" }, { kind: "no-model" }] as const;
    const texts = shown.map((web) => {
      status = { web, vault: { searched: false, indexName: "Main" } };
      modal.refreshStatus();
      return lines()[0];
    });
    expect(texts).toEqual([
      ["External sources index: not used at Economy depth", "off"],
      ["External sources index: not used in Instant", "off"],
      ["External sources index: no usable embedding model", "warning"],
    ]);
    expect(lines()[1]).toEqual(["Vault search: off for this chat · index “Main”", "off"]);

    status = { ...webOn, web: { kind: "off" } };
    modal.refreshStatus();
    expect(lines()[0]).toEqual(["External sources index: off in settings", "off"]);
    modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
    expect(() => button(modal.contentEl, "Load again")).toThrow("Missing button: Load again");
    expect(button(modal.contentEl, "Remove from index")).toBeDefined();
    expect(readAgain).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();

    status = webOn;
    modal.refreshStatus();
    expect(button(modal.contentEl, "Load again")).toBeDefined();
  });

  it("shows an indexed passage with its offset and keeps page titles and preview text literal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pages = fakeChatWebPages();
    const title = "<b>Article</b>";
    const text = `${"repeated ".repeat(500)} middleword <script>literal</script>`;
    await pages.save(page("article", { title, text }));
    const modal = await openIndex(pages);
    const search = modal.contentEl.querySelector<HTMLInputElement>("input[type=search]")!;
    const indexedSearch = vi.spyOn(pages, "search");
    search.value = "mi";
    search.dispatchEvent(new Event("input"));
    await vi.runAllTimersAsync();
    expect(indexedSearch).not.toHaveBeenCalled();

    search.value = "middleword";
    search.dispatchEvent(new Event("input"));
    await vi.runAllTimersAsync();
    expect(rowTitles(modal)).toEqual([title]);
    expect(
      modal.contentEl.querySelector(".attest-chat-index__passages small")?.textContent,
    ).toContain("Character");
    expect(modal.contentEl.querySelector(".attest-chat-index__passages p")?.textContent).toContain(
      "middleword",
    );
    modal.contentEl
      .querySelector<HTMLButtonElement>(".attest-chat-index__title button[aria-expanded]")!
      .click();
    button(modal.contentEl, "Show text").click();
    await settle(3);
    const preview = modal.contentEl.querySelector(".attest-chat-index__page-text")!;
    expect(preview.textContent).toHaveLength(4_000);
    expect(preview.textContent).not.toContain("middleword");
    button(modal.contentEl, "Show more text").click();
    expect(preview.textContent).toBe(text);
    expect(modal.contentEl.querySelector("script, b")).toBeNull();

    let requested: AbortSignal | undefined;
    indexedSearch.mockImplementationOnce(async (_query, { signal }) => {
      requested = signal;
      await new Promise<void>((resolve) =>
        signal?.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { hits: [], matches: "words" };
    });
    search.value = "pending query";
    search.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(150);
    expect(requested?.aborted).toBe(false);
    modal.close();
    expect(requested?.aborted).toBe(true);
    await settle(3);
    expect(modal.contentEl.childElementCount).toBe(0);
  });

  it("removes an indexed copy and retains its source revision and citation", async () => {
    const pages = fakeChatWebPages();
    await pages.save(page("alpha", { url: alphaUrl, finalUrl: alphaUrl }));
    const modal = await openIndex(pages, undefined, "source-1:revision-1");
    expect(rowTags(modal)).toEqual({
      "Alpha source": "External sources index · words only | Cited",
    });
    button(modal.contentEl, "Remove from index").click();
    await settle(3);
    expect(await pages.list()).toHaveLength(0);
    expect(rowTags(modal)).toEqual({ "Alpha source": "Cited" });
    expect(
      modal.contentEl.querySelector('[data-revision-id="source-1:revision-1"]'),
    ).not.toBeNull();
  });

  it("selects all filtered pages past the render batch and removes exactly those after confirmation", async () => {
    const pages = fakeChatWebPages();
    const foundCount = CHAT_SOURCE_RENDER_BATCH + 1;
    for (let index = 0; index < foundCount; index += 1) {
      await pages.save(page(`found-${index}`));
    }
    await pages.save(page("read", { status: "read" }));
    (await pages.save(page("broken")))!.state = "failed";
    const modal = await openIndex(pages);
    expect(modal.contentEl.textContent).toContain(`${foundCount + 1} pages ·`);
    const select = modal.contentEl.querySelector<HTMLInputElement>(
      ".attest-chat-index__pick input",
    )!;
    select.click();
    expect(modal.contentEl.querySelector(".attest-chat-index__selection")?.textContent).toContain(
      "Selected: 54",
    );
    expect(() => button(modal.contentEl, "Load into index")).toThrow("Missing button");

    button(modal.contentEl, `In external sources index · ${foundCount + 1}`).click();
    expect(select.checked).toBe(false);
    expect(
      modal.contentEl.querySelector<HTMLElement>(".attest-chat-index__selection")?.hidden,
    ).toBe(true);
    expect(rowTitles(modal)).toHaveLength(CHAT_SOURCE_RENDER_BATCH);
    select.click();
    expect(modal.contentEl.querySelector(".attest-chat-index__selection")?.textContent).toContain(
      `Selected: ${foundCount + 1}`,
    );
    button(modal.contentEl, "Remove from index").click();
    expect(await pages.list()).toHaveLength(foundCount + 2);
    button(modal.contentEl, "Cancel").click();
    expect(await pages.list()).toHaveLength(foundCount + 2);
    button(modal.contentEl, "Remove from index").click();
    button(modal.contentEl, "Remove").click();
    await settle(3);
    expect((await pages.list()).map(({ evidenceId }) => evidenceId)).toEqual(["broken"]);
  });

  it("confirms clearing the complete index and leaves the registry visible", async () => {
    const pages = fakeChatWebPages();
    await pages.save(page("alpha", { url: alphaUrl, finalUrl: alphaUrl }));
    const modal = await openIndex(pages);
    button(modal.contentEl, "Clear this chat's external sources index").click();
    expect(await pages.list()).toHaveLength(1);
    button(modal.contentEl, "Remove").click();
    await settle(3);
    expect(await pages.list()).toHaveLength(0);
    expect(rowTitles(modal)).toEqual(["Alpha source"]);
  });

  it("rereads a registry-only citation and retains the new copy if a later response is unsafe", async () => {
    takeNotices();
    const pages = fakeChatWebPages();
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      url: alphaUrl,
      finalUrl: alphaUrl,
      content: "Replacement text",
      contentType: "text/plain",
      bytes: 16,
      truncated: false,
      redirects: [],
    } satisfies WebPageFetchResult);
    const reader = new ChatPageReader((url, signal) => ({
      signal,
      run: () =>
        refreshChatWebPage(pages, fetch, url, { evidenceId: "alpha", signal, cited: true }),
    }));
    const embed = vi.spyOn(pages, "embed");
    const modal = await openIndex(pages, reader, "source-1:revision-1");
    button(modal.contentEl, "Load into index").click();
    await settle(3);
    expect(await pages.text("alpha")).toBe("Replacement text");
    expect((await pages.get("alpha"))?.cited).toBe(true);
    expect(embed).toHaveBeenCalledTimes(1);

    fetch.mockResolvedValueOnce({
      ok: true,
      url: alphaUrl,
      finalUrl: "http://127.0.0.1/unsafe",
      content: "Unsafe replacement",
      contentType: "text/plain",
      bytes: 18,
      truncated: false,
      redirects: [],
    } satisfies WebPageFetchResult);
    button(modal.contentEl, "Load again").click();
    await settle(3);
    expect(await pages.text("alpha")).toBe("Replacement text");
    expect(embed).toHaveBeenCalledTimes(1);
    expect(takeNotices().map(({ message }) => message)).toEqual([
      "Pages that could not be read: 1. Existing copies were kept.",
    ]);
  });

  it("reports a reread declined by the quota without embedding or losing the old copy", async () => {
    takeNotices();
    const pages = fakeChatWebPages();
    const original = page("alpha", { url: alphaUrl, finalUrl: alphaUrl });
    await pages.save(original);
    vi.spyOn(pages, "save").mockResolvedValueOnce(undefined);
    const embed = vi.spyOn(pages, "embed");
    const fetch = async () =>
      ({
        ok: true,
        url: alphaUrl,
        finalUrl: alphaUrl,
        content: "Replacement text",
        contentType: "text/plain",
        bytes: 16,
        truncated: false,
        redirects: [],
      }) satisfies WebPageFetchResult;
    const reader = new ChatPageReader((url, signal) => ({
      signal,
      run: () => refreshChatWebPage(pages, fetch, url, { evidenceId: "alpha", signal }),
    }));
    const modal = await openIndex(pages, reader, "source-1:revision-1");
    button(modal.contentEl, "Load again").click();
    await settle(3);
    expect(await pages.text("alpha")).toBe(original.text);
    expect(embed).not.toHaveBeenCalled();
    expect(takeNotices().map(({ message }) => message)).toEqual([
      "Pages that could not be read: 1. Existing copies were kept.",
    ]);
  });

  it("limits selection reads to three and cancels active and queued work on close", async () => {
    const pages = fakeChatWebPages();
    for (let index = 0; index < 8; index += 1) await pages.save(page(`found-${index}`));
    const read = vi.fn(
      (_url: string, signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          signal.addEventListener("abort", () => resolve(false), { once: true });
        }),
    );
    const modal = await openIndex(
      pages,
      new ChatPageReader((url, signal) => ({ signal, run: () => read(url, signal) })),
    );
    modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
    button(modal.contentEl, "Load into index").click();
    await settle(3);
    expect(read).toHaveBeenCalledTimes(3);
    expect(modal.contentEl.textContent).toContain("Pages processed: 0 of 9");
    modal.close();
    await settle(3);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
    expect(modal.contentEl.childElementCount).toBe(0);
  });
});

it("keeps a targeted source in its sorted position when loading more after closing it", async () => {
  const pages = fakeChatWebPages();
  for (let index = 0; index < CHAT_SOURCE_RENDER_BATCH + 3; index += 1) {
    await pages.save(page(`row-${index}`, { title: `Page ${String(index).padStart(2, "0")}` }));
  }
  const modal = await openIndex(pages, undefined, "source-1:revision-1");
  button(modal.contentEl, "Sort by Title").click();
  button(modal.contentEl, "Sort by Title").click();
  const targeted = modal.contentEl.querySelector<HTMLButtonElement>(
    'button[aria-expanded="true"]',
  )!;
  expect(targeted.textContent).toContain("Alpha source");
  targeted.click();
  button(modal.contentEl, "Load more sources").click();
  expect(rowTitles(modal)).toHaveLength(CHAT_SOURCE_RENDER_BATCH + 4);
  expect(rowTitles(modal).at(-1)).toBe("Alpha source");
});

it("finishes every confirmed removal when the window closes during the first removal", async () => {
  const pages = fakeChatWebPages();
  await pages.save(page("one"));
  await pages.save(page("two"));
  const first = deferred<void>();
  const remove = pages.remove.bind(pages);
  vi.spyOn(pages, "remove").mockImplementationOnce(async (id) => {
    await first.promise;
    await remove(id);
  });
  const list = vi.spyOn(pages, "list");
  const modal = await openIndex(pages);
  modal.contentEl.querySelector<HTMLInputElement>(".attest-chat-index__pick input")!.click();
  button(modal.contentEl, "Remove from index").click();
  button(modal.contentEl, "Remove").click();
  modal.close();
  first.resolve();
  await eventually(async () => {
    expect(await pages.get("one")).toBeUndefined();
    expect(await pages.get("two")).toBeUndefined();
  });
  expect(list).toHaveBeenCalledOnce();
  expect(modal.contentEl.childElementCount).toBe(0);
});
