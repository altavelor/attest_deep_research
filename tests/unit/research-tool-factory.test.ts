import { createResearchToolRegistry } from "@adapters/research-tools";
import { ResearchRetriever } from "@application/contracts";
import type { ImageCandidate } from "@core/media";
import { ChatWebPages, SearchProvider, VaultWriter } from "@application/ports";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { mcpSourceToolset } from "../support/mcpSourceToolset";
import { fakeParentRun, recordingDelegator } from "../support/subAgentSessions";
import { mapSourcesContext } from "../support/mapSourcesFakes";
import { ImageDeliveryQueue } from "@application/research";
import { fakePictureServices } from "../support/pictureServices";

function picturesFake() {
  return {
    queue: new ImageDeliveryQueue(4),
    ...fakePictureServices({
      "url:https://images.example.org/a.png": {
        ok: false,
        code: "image-download-failed",
        message: "no",
        retryable: false,
      },
    }),
  };
}

describe("createResearchToolRegistry", () => {
  it("creates only explicitly permitted tools and a fresh answer-scoped registry", () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({ chunks: [], citations: [], usedFallback: false }),
    };
    const provider: SearchProvider = { search: vi.fn().mockResolvedValue([]) };
    const urlStatusChecker = { checkUrls: vi.fn().mockResolvedValue([]) };
    const options = {
      retriever,
      searchProvider: provider,
      urlStatusChecker,
      availability: {
        searchMode: "indexAndWeb" as const,
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: true,
        webProviderAvailable: true,
      },
    };

    const first = createResearchToolRegistry(options);
    const second = createResearchToolRegistry(options);

    expect(first.tools.definitions().map((definition) => definition.function.name)).toEqual([
      "search_index",
      "list_index_sources",
      "list_index_chunks",
      "read_index_chunk",
      "read_index_section",
      "find_in_index",
      "summarize_index_source",
      "get_index_source_outline",
      "search_index_by_metadata",
      "get_source_metadata",
      "get_source_summary",
      "list_shared_references",
      "find_claims",
      "list_index_urls",
      "check_urls",
      "search_web",
      "present_image_gallery",
      "present_chart",
    ]);
    expect(first.evidence).not.toBe(second.evidence);
  });

  const DIRECT_PAGE_TOOLS = [
    "search_web",
    "fetch_web_page",
    "fetch_url",
    "fetch_web_section",
    "list_page_links",
    "find_in_pages",
    "read_page_range",
  ];
  const PAGE_INDEX_TOOLS = [
    "search_index",
    "list_index_sources",
    "list_index_chunks",
    "read_index_chunk",
    "read_index_section",
    "find_in_index",
    "summarize_index_source",
    "get_index_source_outline",
  ];
  const BASIC_PAGE_TOOLS = [
    "search_index",
    "list_index_sources",
    "read_index_chunk",
    "get_index_source_outline",
  ];
  const VAULT_ONLY_TOOLS = [
    "search_index_by_metadata",
    "get_source_metadata",
    "get_source_summary",
    "list_shared_references",
    "find_claims",
    "list_index_urls",
  ];

  it.each([
    ["direct web-only", "webOnly", true, "full", DIRECT_PAGE_TOOLS],
    [
      "direct with the vault",
      "indexAndWeb",
      true,
      "basic",
      [...PAGE_INDEX_TOOLS, ...VAULT_ONLY_TOOLS, ...DIRECT_PAGE_TOOLS],
    ],
    [
      "basic indexed web-only",
      "webOnly",
      false,
      undefined,
      [...BASIC_PAGE_TOOLS, "search_web", "load_web_pages", "list_page_links"],
    ],
    [
      "full indexed web-only",
      "webOnly",
      false,
      "full",
      [...PAGE_INDEX_TOOLS, "search_web", "load_web_pages", "list_page_links"],
    ],
    [
      "basic indexed with the vault",
      "indexAndWeb",
      false,
      "basic",
      [...PAGE_INDEX_TOOLS, ...VAULT_ONLY_TOOLS, "search_web", "load_web_pages", "list_page_links"],
    ],
    ["index-only", "indexOnly", false, "full", [...PAGE_INDEX_TOOLS, ...VAULT_ONLY_TOOLS]],
  ] as const)(
    "offers the page reading tools of a %s run",
    (_, searchMode, direct, pageToolSet, names) => {
      const created = createResearchToolRegistry({
        answerMedia: false,
        retriever: { search: vi.fn(), listIndexSources: vi.fn() },
        searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
        webPages: { direct } as unknown as ChatWebPages,
        ...(pageToolSet ? { pageToolSet } : {}),
        availability: {
          searchMode,
          noteAccess: false,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: true,
          webProviderAvailable: true,
        },
      });

      expect(created.tools.definitions().map((definition) => definition.function.name)).toEqual(
        names,
      );
      const fetchParameters = created.tools
        .definitions(["fetch_web_page", "fetch_url"])
        .map(({ function: { parameters } }) => Object.keys(parameters.properties as object));
      expect(fetchParameters).toEqual(
        direct
          ? [
              ["resultIds", "task"],
              ["url", "task"],
            ]
          : [],
      );
      const scope =
        direct || searchMode === "indexOnly"
          ? undefined
          : searchMode === "webOnly"
            ? "pages"
            : "vault-and-pages";
      expect(created.tools.pageScope("search_index")).toBe(scope);
      expect(created.tools.pageToolSet()).toBe(scope && (pageToolSet ?? "basic"));
    },
  );

  it.each([
    [
      "the chat index, whose pages are the saved MCP results",
      false,
      ["search_index", "list_index_sources", "read_index_chunk", "add_to_index"],
      ["find_in_pages", "read_page_range"],
    ],
    [
      "the memory of the run, with the text kept until the answer ends",
      true,
      ["find_in_pages", "read_page_range", "add_to_index"],
      ["search_index", "list_index_sources", "read_index_chunk"],
    ],
  ])("offers a run with an MCP source and no web search %s", (_name, direct, offered, absent) => {
    const webPages = direct ? { ...fakeChatWebPages(), direct: true } : fakeChatWebPages();
    const created = createResearchToolRegistry({
      availability: {
        searchMode: "indexOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      webPages,
      mcp: mcpSourceToolset("Text."),
      mcpEvidence: true,
    });
    const names = created.tools.definitions().map((definition) => definition.function.name);

    expect(names).toEqual(expect.arrayContaining(offered));
    for (const name of [...absent, "search_web", "fetch_web_page", "load_web_pages"]) {
      expect(names).not.toContain(name);
    }
    expect(created.tools.pageContent()).toBe("mcp");
    const [add] = created.tools.definitions(["add_to_index"]);
    expect(add!.function.description.includes("for the rest of this answer")).toBe(direct);
  });

  it("registers the page tools once for a run that keeps its pages in memory, searches the web and has an MCP source", () => {
    const created = createResearchToolRegistry({
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      webPages: { ...fakeChatWebPages(), direct: true },
      mcp: mcpSourceToolset("Text."),
      mcpEvidence: true,
    });
    const names = created.tools.definitions().map((definition) => definition.function.name);

    expect(names).not.toContain("add_to_index");
    expect(names.filter((name) => name === "find_in_pages")).toHaveLength(1);
    expect(names.filter((name) => name === "read_page_range")).toHaveLength(1);
    expect(created.tools.pageContent()).toBeUndefined();
  });

  it.each([
    ["webOnly", true],
    ["indexAndWeb", true],
    ["indexOnly", false],
    ["none", false],
  ] as const)(
    "exposes MCP link reading in %s only when web is enabled",
    async (searchMode, readable) => {
      const url = "https://example.com/article";
      const fetchPage = vi.fn().mockResolvedValue({
        ok: true,
        finalUrl: url,
        content: "Article text.",
        contentType: "text/html",
        truncated: false,
      });
      const created = createResearchToolRegistry({
        availability: {
          searchMode,
          noteAccess: false,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: false,
        },
        webPageReader: { fetchPage },
        mcp: mcpSourceToolset(url),
        mcpEvidence: true,
      });
      expect(created.tools.has("search_web")).toBe(false);
      expect(created.tools.has("fetch_url")).toBe(readable);
      if (readable) {
        const result = await created.tools.execute({
          id: "read",
          name: "fetch_url",
          arguments: { url },
        });
        expect(result).toMatchObject({ ok: true, value: { content: "Article text." } });
        expect(fetchPage).toHaveBeenCalledWith(url, expect.anything());
      }
    },
  );

  it("keeps page text but omits answer media tools and fetched image handles when disabled", async () => {
    const url = "https://example.com/article";
    const content = "Body with a photo.";
    const created = createResearchToolRegistry({
      answerMedia: false,
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
      documentImages: vi.fn(async () => []),
      images: picturesFake(),
      searchProvider: {
        search: vi.fn(),
        fetchPage: vi.fn().mockResolvedValue({
          ok: true,
          finalUrl: url,
          content,
          contentType: "text/html",
          truncated: false,
          pageImages: [
            {
              id: "page:photo",
              origin: "page",
              fullUrl: "https://example.com/photo.jpg",
              alt: "A photo",
              sourceUrl: url,
              sourceLabel: "example.com",
            },
          ],
        }),
      },
    });

    const result = await created.tools.execute({
      id: "fetch",
      name: "fetch_url",
      arguments: { url },
    });

    expect
      .soft(
        created.tools.definitions([
          "search_images",
          "present_image_gallery",
          "present_chart",
          "fetch_images",
        ]),
      )
      .toEqual([]);
    expect(result).toMatchObject({ ok: true, value: { content } });
    if (result.ok) expect(result.value).not.toHaveProperty("imageIds");
  });

  it("offers search_images only while an image resource is enabled", () => {
    const names = (sources: unknown[]) =>
      createResearchToolRegistry({
        availability: {
          searchMode: "none",
          noteAccess: true,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: false,
        },
        noteTools: {
          setCitationProvider: vi.fn(),
          definitions: () => [],
          mutationEnabled: () => false,
          execute: vi.fn(),
        },
        imageSearch: { enabledImageSources: () => sources as never },
        documentImages: async () => [],
      })
        .tools.definitions()
        .map((definition) => definition.function.name);

    expect(names([])).not.toContain("search_images");
    expect(names([{}])).toContain("search_images");
  });

  it("offers fetch_images only with picture services and takes addresses only where the web is open", async () => {
    const build = (searchMode: "none" | "webOnly", images?: ReturnType<typeof picturesFake>) =>
      createResearchToolRegistry({
        availability: {
          searchMode,
          noteAccess: true,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: searchMode === "webOnly",
        },
        noteTools: {
          setCitationProvider: vi.fn(),
          definitions: () => [],
          mutationEnabled: () => false,
          execute: vi.fn(),
        },
        ...(searchMode === "webOnly" ? { searchProvider: { search: vi.fn() } } : {}),
        ...(images ? { images } : {}),
      });
    const call = (created: ReturnType<typeof build>) =>
      created.tools.execute({
        id: "view",
        name: "fetch_images",
        arguments: { urls: ["https://images.example.org/a.png"] },
      });
    const closed = picturesFake();
    const open = picturesFake();

    expect(build("none").tools.has("fetch_images")).toBe(false);
    expect(await call(build("none", closed))).toMatchObject({
      ok: true,
      value: { failed: [{ code: "image-url-not-allowed" }] },
    });
    expect(await call(build("webOnly", open))).toMatchObject({
      ok: true,
      value: { failed: [{ code: "image-download-failed" }] },
    });
    expect([closed.loader.load.mock.calls.length, open.loader.load.mock.calls.length]).toEqual([
      0, 1,
    ]);
  });

  it("lists vault images in note and index results only while answer media is on", async () => {
    const candidate: ImageCandidate = {
      id: "vault:Notes/A.md#link:d.png",
      origin: "document",
      vaultSource: { documentPath: "d.png", locator: "file" },
      alt: "d",
      sourceUrl: "Notes/A.md",
      sourceLabel: "A.md",
      description: "A diagram",
      descriptionSource: "alt",
      position: { kind: "offset", at: 5 },
    };
    const outputs = async (answerMedia: boolean) => {
      const created = createResearchToolRegistry({
        answerMedia,
        availability: {
          searchMode: "indexOnly",
          noteAccess: true,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: true,
          webProviderAvailable: false,
        },
        noteTools: {
          setCitationProvider: vi.fn(),
          definitions: () => [],
          mutationEnabled: () => false,
          execute: async () => ({
            ok: true,
            result: JSON.stringify({ ok: true }),
            images: [candidate],
          }),
        },
        retriever: {
          search: async () => ({
            chunks: [
              {
                id: "c1",
                source: {
                  id: "s1",
                  kind: "markdown",
                  title: "A",
                  path: "Notes/A.md",
                  headingPath: [],
                  startOffset: 0,
                  endOffset: 20,
                },
                text: "text",
                score: 1,
                contentHash: "h",
              },
            ],
            citations: [],
            usedFallback: false,
          }),
        } as never,
        documentImages: async () => [candidate],
      });
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await created.tools.execute({ id: name, name, arguments: args });
        return result.ok ? (result.value as { images?: unknown[] }).images : undefined;
      };
      return [
        await call("read_note", { path: "Notes/A.md" }),
        await call("search_index", { query: "text" }),
      ];
    };

    expect(await outputs(true)).toEqual([
      [expect.objectContaining({ description: "A diagram" })],
      [expect.objectContaining({ description: "A diagram" })],
    ]);
    expect(await outputs(false)).toEqual([undefined, undefined]);
  });

  it("does not expose or report index and web tools when dependencies are absent", () => {
    const created = createResearchToolRegistry({
      availability: {
        searchMode: "indexAndWeb",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: true,
        webProviderAvailable: true,
      },
    });

    expect(created.tools.definitions()).toEqual([]);
  });

  it("offers run_js whenever a script runner is supplied, even with no evidence source", () => {
    const created = createResearchToolRegistry(
      {
        availability: {
          searchMode: "none",
          noteAccess: false,
          activeFileAccess: false,
          noteMutationAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: false,
        },
      },
      { scriptRunner: { run: vi.fn() } },
    );

    expect(created.tools.definitions().map((definition) => definition.function.name)).toEqual([
      "run_js",
    ]);
  });

  it("offers document and image saving only with vault edit permission", () => {
    const searchProvider: SearchProvider = {
      search: vi.fn().mockResolvedValue([]),
      fetchDocument: vi.fn(),
    };
    const vaultWriter: VaultWriter = {
      exists: vi.fn(),
      createFile: vi.fn(),
      createBinaryFile: vi.fn(),
      modifyFile: vi.fn(),
      appendFile: vi.fn(),
      readFile: vi.fn(),
      trashFile: vi.fn(),
      ensureFolder: vi.fn(),
    };
    const availability = {
      searchMode: "webOnly" as const,
      noteAccess: false,
      activeFileAccess: false,
      noteMutationAccess: false,
      retrieverAvailable: false,
      webProviderAvailable: true,
    };

    const withoutPermission = createResearchToolRegistry({
      searchProvider,
      vaultWriter,
      availability,
    });
    const withPermission = createResearchToolRegistry({
      searchProvider,
      vaultWriter,
      availability: { ...availability, noteMutationAccess: true },
    });

    expect(withoutPermission.tools.definitions(["download_document", "save_vault_image"])).toEqual(
      [],
    );
    expect(
      withPermission.tools
        .definitions(["download_document", "save_vault_image"])
        .map((tool) => tool.function.name),
    ).toEqual(["download_document", "save_vault_image"]);
  });

  it("uses the application-provided transport for document probes", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(undefined, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
    );
    const created = createResearchToolRegistry(
      {
        searchProvider: {
          search: vi.fn().mockResolvedValue([]),
          fetchDocument: vi.fn(),
        },
        vaultWriter: {
          exists: vi.fn(),
          createFile: vi.fn(),
          createBinaryFile: vi.fn(),
          modifyFile: vi.fn(),
          appendFile: vi.fn(),
          readFile: vi.fn(),
          trashFile: vi.fn(),
          ensureFolder: vi.fn(),
        },
        availability: {
          searchMode: "webOnly",
          noteAccess: false,
          activeFileAccess: false,
          noteMutationAccess: true,
          retrieverAvailable: false,
          webProviderAvailable: true,
        },
      },
      { fetch: fetchImpl as unknown as typeof fetch },
    );

    await created.tools.execute({
      id: "probe",
      name: "probe_document_url",
      arguments: { url: "https://example.com/paper.pdf" },
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.com/paper.pdf",
      expect.objectContaining({ method: "HEAD" }),
    );
  });

  it("exposes URL inventory tools in index-only mode when index dependencies exist", () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({ chunks: [], citations: [], usedFallback: false }),
      listIndexedUrls: vi.fn().mockResolvedValue({ items: [] }),
    };
    const urlStatusChecker = { checkUrls: vi.fn().mockResolvedValue([]) };

    const created = createResearchToolRegistry({
      retriever,
      urlStatusChecker,
      availability: {
        searchMode: "indexOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: true,
        webProviderAvailable: false,
      },
    });

    expect(created.tools.definitions().map((definition) => definition.function.name)).toEqual([
      "search_index",
      "list_index_sources",
      "list_index_chunks",
      "read_index_chunk",
      "read_index_section",
      "find_in_index",
      "summarize_index_source",
      "get_index_source_outline",
      "search_index_by_metadata",
      "get_source_metadata",
      "get_source_summary",
      "list_shared_references",
      "find_claims",
      "list_index_urls",
      "check_urls",
      "present_image_gallery",
      "present_chart",
    ]);
  });

  it("exposes map_sources only with a parent batch context and index, run_subagent with a delegator", () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({ chunks: [], citations: [], usedFallback: false }),
    };
    const subAgentMapSources = mapSourcesContext().context;

    const indexed = createResearchToolRegistry({
      retriever,
      subAgentMapSources,
      subAgentDelegator: recordingDelegator().delegator,
      subAgentParent: fakeParentRun().parent,
      availability: {
        searchMode: "indexOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: true,
        webProviderAvailable: false,
      },
    });
    const indexedNames = indexed.tools.definitions().map((definition) => definition.function.name);
    expect(indexedNames).toContain("run_subagent");
    expect(indexedNames).toContain("map_sources");
    expect(indexedNames).toContain("get_map_sources_result");

    const webOnly = createResearchToolRegistry({
      searchProvider: { search: vi.fn().mockResolvedValue([]) },
      subAgentMapSources,
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
    });
    const webNames = webOnly.tools.definitions().map((definition) => definition.function.name);
    expect(webNames).not.toContain("run_subagent");
    expect(webNames).not.toContain("map_sources");
  });
});
