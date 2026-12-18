import { createResearchToolRegistry } from "@adapters/research-tools";
import { ResearchRetriever } from "@application/contracts";
import { ChatWebPages, SearchProvider, VaultWriter } from "@application/ports";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { mcpSourceToolset } from "../support/mcpSourceToolset";
import { fakeParentRun, recordingDelegator } from "../support/subAgentSessions";
import { mapSourcesContext } from "../support/mapSourcesFakes";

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
      documentImageCandidates: vi.fn(async () => []),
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
      .soft(created.tools.definitions(["search_images", "present_image_gallery", "present_chart"]))
      .toEqual([]);
    expect(result).toMatchObject({ ok: true, value: { content } });
    if (result.ok) expect(result.value).not.toHaveProperty("imageIds");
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

  it("does not expose document downloads until note mutation access is explicitly enabled", () => {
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

    expect(withoutPermission.tools.definitions().map((tool) => tool.function.name)).not.toContain(
      "download_document",
    );
    expect(withPermission.tools.definitions().map((tool) => tool.function.name)).toContain(
      "download_document",
    );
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
