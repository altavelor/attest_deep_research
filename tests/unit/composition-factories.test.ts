import { describe, expect, it, vi } from "vitest";

const { createWebSearchProvider, researchServiceOptions } = vi.hoisted(() => ({
  createWebSearchProvider: vi.fn(),
  researchServiceOptions: [] as Record<string, unknown>[],
}));

vi.mock("@apps/obsidian/composition/webSearchFactory", () => ({
  createWebSearchProvider,
  createWebPageReader: () => ({}),
}));

vi.mock("@application/use-cases/research", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ResearchService: class {
    constructor(options: Record<string, unknown>) {
      researchServiceOptions.push(options);
    }
  },
}));

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import type { NoteToolService } from "@adapters/research-tools";
import type { ContextAssembler } from "@application/use-cases/chat";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { DEFAULT_SETTINGS, DEFAULT_INDEX_PROFILE } from "@adapters/settings";
import type { CompositionContext } from "@apps/obsidian/composition/factories";
import {
  createIndexingService,
  createResearchService,
  createSearchProvider,
} from "@apps/obsidian/composition/factories";
import { createTranslator } from "@adapters/i18n";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { fakePictureServices } from "../support/pictureServices";
import type { ResearchToolsetFactory } from "@application/research";
import { webEvidenceId } from "@application/sources";

describe("composition factories", () => {
  it("passes settings and shared infrastructure into the web-search factory", () => {
    const settings = { ...DEFAULT_SETTINGS };
    const logger = { logError: vi.fn() };
    const health = { getIssue: vi.fn() };
    const cache = { get: vi.fn(), put: vi.fn() };
    const provider = { search: vi.fn() };
    const intentClassifier = { classify: vi.fn() };
    createWebSearchProvider.mockReturnValue(provider);
    const ctx = {
      getSettings: () => settings,
      logger,
      webSourceHealth: health,
      webSearchCache: cache,
      isMobile: true,
    } as unknown as CompositionContext;

    expect(createSearchProvider(ctx, intentClassifier)).toBe(provider);
    expect(createWebSearchProvider).toHaveBeenCalledWith({
      settings,
      logger,
      health,
      cache,
      intentClassifier,
      isMobile: true,
    });
  });
});

describe("research service composition", () => {
  const chatProfile = {
    id: "chat",
    name: "Chat",
    serverProfileId: "server",
    modelName: "chat-model",
    toolsEnabled: false,
    reasoning: { mode: "off" as const, summary: "off" as const },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const serverProfile = {
    id: "server",
    name: "Server",
    apiFormat: "openai-compatible" as const,
    baseUrl: "http://localhost:1234/v1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  const embeddingProfile = {
    id: "embedding",
    name: "Embedding",
    serverProfileId: "server",
    modelName: "embed-model",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  function createContext(indexed = false): CompositionContext {
    const settings = {
      ...DEFAULT_SETTINGS,
      serverProfiles: [serverProfile],
      chatModelProfiles: [{ ...chatProfile }],
      embeddingModelProfiles: indexed ? [embeddingProfile] : [],
      expandSearchQuery: true,
      indexProfiles: [DEFAULT_INDEX_PROFILE].map((profile) => ({
        ...profile,
        embeddingModelProfileId: "embedding",
        ...(indexed ? { isSuspended: false, lastIndexedAt: "2026-01-01T00:00:00.000Z" } : {}),
      })),
      newChatDefaults: { ...DEFAULT_SETTINGS.newChatDefaults, chatModelProfileId: "chat" },
    };

    return {
      app: { vault: {}, metadataCache: {}, workspace: {} },
      logger: {
        logError: vi.fn(),
        logRequest: vi.fn(),
        logResponse: vi.fn(),
        logIndexingFile: vi.fn(),
        logIndexingPerformance: vi.fn(),
      },
      translator: createTranslator("en"),
      pdfTextCache: {},
      webSourceHealth: { getIssue: vi.fn() },
      warmCaches: {
        contextFiles: () => ({}),
        languageInventory: () => ({ getLanguageInventory: async () => [] }),
      },
      fileSystem: {},
      getSettings: () => settings,
      saveSettings: async () => {},
      getIndexingState: () => ({ status: "idle", indexedFiles: 0, isStale: false }),
    } as unknown as CompositionContext;
  }

  function composedOptions(
    ctx: CompositionContext,
    searchMode?: Parameters<typeof createResearchService>[3],
    chatId?: string | null,
  ): Record<string, unknown> {
    researchServiceOptions.length = 0;
    createWebSearchProvider.mockReturnValue({ search: vi.fn() });
    createResearchService(ctx, "chat", undefined, searchMode, chatId);
    return researchServiceOptions.at(-1)!;
  }

  it("keeps vault reads available while the profile switch controls vault edits", () => {
    const ctx = createContext();
    ctx.pictures = fakePictureServices();
    const profile = ctx.getSettings().chatModelProfiles[0];
    profile.imagesEnabled = false;
    profile.capabilities = {
      chat: true,
      embeddings: false,
      detectionSource: "format-default",
      toolCalling: {
        formatDefault: {
          calls: true,
          choiceRequired: false,
          choiceSpecific: false,
          parallelCalls: false,
        },
      },
    };

    const readOnly = composedOptions(ctx, "none");
    const notes = readOnly.noteTools as NoteToolService;
    expect(notes?.supports("read_note")).toBe(true);
    expect(notes.supports("create_note")).toBe(false);
    expect(readOnly.vaultWriter).toBeUndefined();

    profile.toolsEnabled = true;
    const enabled = composedOptions(ctx, "none");
    const editable = enabled.noteTools as NoteToolService;
    expect(
      ["create_note", "update_note", "delete_note"].map((name) => editable.supports(name)),
    ).toEqual([true, true, true]);
    expect(enabled.vaultWriter).toBeDefined();
    expect(enabled.pictureServices).toMatchObject({ loader: { load: expect.any(Function) } });
    expect(enabled.picturesAvailable).toBeUndefined();
  });

  it("opens the store for a web-only turn with a chat ID and allows a turn without one", () => {
    const webPages = fakeChatWebPages();
    const open = vi.fn(() => webPages);
    const context = {
      ...createContext(),
      webPages: { open, copy: vi.fn(), delete: vi.fn(), dispose: vi.fn() },
    };

    const options = composedOptions(context, "webOnly", "chat-1");
    expect(options.webPages).toBe(webPages);
    expect(composedOptions(context, "webOnly", null)).not.toHaveProperty("webPages");
    expect(open).toHaveBeenCalledExactlyOnceWith("chat-1");
    expect(() => createResearchService(createContext(), "chat", undefined, "none")).not.toThrow();
  });

  it("reads a file the chat stores through the context of its run", async () => {
    const context = createContext();
    context.warmCaches.contextFiles = () => ({
      listPaths: async () => [],
      readFile: async () => "",
    });
    context.attachedFiles = new FileAttachedFileStore({ fileSystem: new MemoryFileSystem() });
    await context.attachedFiles.save(
      { kind: "chat", id: "chat-1" },
      "one",
      "a.md",
      new TextEncoder().encode("# A\n\nStored answer."),
    );

    const assembler = composedOptions(context, "none", "chat-1")
      .contextAssembler as ContextAssembler;
    const result = await assembler.assemble({
      question: "What does it say?",
      contextMode: "include",
      contextPaths: ["attest-file:one/a.md"],
      evidenceLimit: 4,
    });

    expect(result.explicitEvidence[0]?.text).toContain("Stored answer.");
  });

  it("cuts the pages of an indexed run by the index profile chunking it started with", async () => {
    const url = "https://example.com/a";
    const context = createContext(true);
    context.getSettings().indexProfiles[0]!.chunkSize = 100;
    const webPages = fakeChatWebPages();
    await webPages.save({
      evidenceId: webEvidenceId(url),
      url,
      finalUrl: url,
      title: "Page",
      snippet: "",
      contentType: "text/plain",
      version: "first",
      truncated: false,
      status: "found",
      text: Array.from({ length: 3 }, () => "word ".repeat(16).trim()).join("\n\n"),
    });
    const toolsetFactory = composedOptions(context, "webOnly")
      .toolsetFactory as ResearchToolsetFactory;
    const { tools } = toolsetFactory({
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      webPages,
      pageToolSet: "full",
    });
    const settings = context.getSettings();
    settings.webIndex = { ...settings.webIndex, enabled: false };

    const loaded = await tools.execute({
      id: "load",
      name: "load_web_pages",
      arguments: { urls: [url] },
    });
    const listed = await tools.execute({
      id: "list",
      name: "list_index_chunks",
      arguments: { sourcePath: url },
    });

    expect(listed).toMatchObject({ ok: true, value: { totalCount: 3 } });
    expect(loaded).toMatchObject({ ok: true, value: { pages: [{ ok: true, fragments: 3 }] } });
  });

  it.each([
    ["no reading model is chosen", undefined, "chat-model", false],
    ["a usable one is chosen", "reader", "reader-model", true],
    ["a chosen one was deleted", "gone", "chat-model", false],
  ])("reads pages with the right model when %s", async (_, chosen, model, own) => {
    const context = createContext();
    const settings = context.getSettings();
    settings.chatModelProfiles = [
      chatProfile,
      { ...chatProfile, id: "reader", modelName: "reader-model" },
    ];
    if (chosen) settings.pageReaderModelProfileId = chosen;
    const options = composedOptions(context, "webOnly") as {
      pageExtractorFactory: (chatModel: unknown) => {
        extract: (request: unknown) => Promise<unknown>;
      };
      pageReaderChatModel?: unknown;
    };
    const requested: string[] = [];
    const chatModel = {
      async *streamChat(request: { model: string }) {
        requested.push(request.model);
        yield { content: "[]", isComplete: true };
      },
    };

    await options.pageExtractorFactory(chatModel).extract({ task: "Why?", text: "A page." });

    expect(requested).toEqual([model]);
    expect(options.pageReaderChatModel !== undefined).toBe(own);
  });

  it.each([
    ["a verified vision model", { vision: { formatDefault: false, probe: true } }, undefined, true],
    [
      "a model with its images switched off",
      { vision: { formatDefault: false, probe: true } },
      false,
      false,
    ],
  ])("offers picture services for %s only when it can see", (_, capabilities, enabled, offered) => {
    const context = createContext();
    const pictures = { loader: {}, normalizer: {}, downloader: {} };
    context.pictures = pictures as never;
    context.getSettings().chatModelProfiles = [
      {
        ...chatProfile,
        capabilities,
        ...(enabled === undefined ? {} : { imagesEnabled: enabled }),
      } as never,
    ];

    const options = composedOptions(context, "webOnly");

    expect(options.picturesAvailable).toBe(offered ? true : undefined);
    expect(options.pictureServices).toEqual(
      offered
        ? expect.objectContaining({
            normalizer: pictures.normalizer,
            downloader: pictures.downloader,
          })
        : undefined,
    );
  });

  it("gives a run its own page renderer, the PDF limit of the platform and a store owner only for a saved chat", () => {
    const context = createContext();
    const inspector = { inspect: vi.fn() };
    const shared = { renderer: {}, inspector };
    context.pictures = { loader: {}, normalizer: {}, downloader: {}, pages: shared } as never;
    context.chatImages = { save: vi.fn() } as never;

    const saved = composedOptions(context, "webOnly", "chat-1");
    const unsaved = composedOptions(context, "webOnly", null);
    const mobile = composedOptions({ ...context, isMobile: true }, "webOnly", "chat-1");

    expect(saved.pdfResponseBytes).toBe(32 * 1024 * 1024);
    expect(mobile.pdfResponseBytes).toBe(16 * 1024 * 1024);
    expect(saved.chatImages).toEqual({
      store: context.chatImages,
      owner: { kind: "chat", id: "chat-1" },
    });
    expect(unsaved).not.toHaveProperty("chatImages");
    expect(saved.pdfPages).toMatchObject({ inspector });
    expect(saved.pageRenderer).toBe((saved.pdfPages as { renderer: unknown }).renderer);
    expect(saved.pageRenderer).not.toBe(shared.renderer);
    expect(saved.pageRenderer).not.toBe(composedOptions(context, "webOnly", "chat-1").pageRenderer);
  });

  it("keeps a direct run's pages in memory and leaves the chat store closed", () => {
    const open = vi.fn(() => fakeChatWebPages());
    const context = {
      ...createContext(),
      webPages: { open, copy: vi.fn(), delete: vi.fn(), dispose: vi.fn() },
    };
    researchServiceOptions.length = 0;
    createWebSearchProvider.mockReturnValue({ search: vi.fn() });

    createResearchService(context, "chat", undefined, "webOnly", "chat-1", "direct");

    expect(researchServiceOptions.at(-1)!.webPages).toMatchObject({ direct: true });
    expect(open).not.toHaveBeenCalled();
  });

  it("still requires a built index for a turn that reads the vault", () => {
    createWebSearchProvider.mockReturnValue({ search: vi.fn() });

    expect(() => createResearchService(createContext(), "chat", undefined, "indexAndWeb")).toThrow(
      "Index this profile before using it in chat or search.",
    );
    expect(() => createResearchService(createContext(), "chat")).toThrow(
      "Index this profile before using it in chat or search.",
    );
  });

  it("composes a turn whose index is optional without a retriever until an index is built", () => {
    createWebSearchProvider.mockReturnValue({ search: vi.fn() });
    const retrieverWith = (ctx: CompositionContext) => {
      createResearchService(ctx, "chat", undefined, "indexOnly", null, "indexed", {
        indexOptional: true,
      });
      return researchServiceOptions.at(-1)!.retriever;
    };

    expect(retrieverWith(createContext())).toBeUndefined();
    expect(retrieverWith(createContext(true))).toBeDefined();
    const orphaned = createContext(true);
    orphaned.getSettings().embeddingModelProfiles = [];
    expect(retrieverWith(orphaned)).toBeUndefined();
    const unreachable = createContext(true);
    const settings = unreachable.getSettings();
    settings.serverProfiles.push({ ...settings.serverProfiles[0]!, id: "gone", isSuspended: true });
    settings.embeddingModelProfiles = [{ ...embeddingProfile, serverProfileId: "gone" }];
    expect(retrieverWith(unreachable)).toBeUndefined();
  });

  it("keeps every index-backed collaborator for a turn that reads the vault", () => {
    const options = composedOptions(createContext(true), "indexAndWeb");

    expect(options.retriever).toBeDefined();
    expect(options.queryExpansion).toBeDefined();
    expect(options.documentImages).toBeDefined();
    expect(options.indexDescription).toBeDefined();
    expect(options.contextAssembler).toBeDefined();
  });

  it("excludes the active vault configuration directory from indexing", async () => {
    const ctx = createContext(true);
    ctx.app.vault.configDir = ".config/obsidian";
    const service = createIndexingService(ctx, DEFAULT_INDEX_PROFILE.id, vi.fn());
    const fileProcessor = (
      service as unknown as {
        fileProcessor: {
          process(file: {
            path: string;
            extension: string;
            modifiedTime: number;
          }): Promise<{ skipped: boolean }>;
        };
      }
    ).fileProcessor;

    await expect(
      fileProcessor.process({
        path: ".config/obsidian/plugins/example/README.md",
        extension: "md",
        modifiedTime: 1,
      }),
    ).resolves.toMatchObject({ skipped: true });
  });

  it("omits index-backed collaborators from a web-only turn but still reports index status", () => {
    const options = composedOptions(createContext(true), "webOnly");

    expect(options.retriever).toBeUndefined();
    expect(options.queryExpansion).toBeUndefined();
    expect(options.documentImages).toBeUndefined();
    expect(options.indexDescription).toBeUndefined();
    expect(options.contextAssembler).toBeDefined();
    expect((options.getIndexStatus as () => unknown)()).toMatchObject({
      status: "idle",
      available: true,
    });
  });

  it("composes attached-source context when the vault has no index profile at all", () => {
    const ctx = createContext();
    const settings = ctx.getSettings() as { indexProfiles: unknown[] };
    settings.indexProfiles = [];

    const options = composedOptions(ctx, "none");

    expect(options.contextAssembler).toBeDefined();
    expect(options.retriever).toBeUndefined();
  });

  it("reports index status for a turn composed without a built index", () => {
    const options = composedOptions(createContext(), "none");

    expect((options.getIndexStatus as () => unknown)()).toMatchObject({ available: false });
  });

  it.each([
    [true, ["run_js"]],
    [false, []],
  ])("offers sandboxed calculations only while the setting is %s", (enabled, expected) => {
    const ctx = createContext();
    (ctx.getSettings() as { scriptCalculations: boolean }).scriptCalculations = enabled;
    const toolsetFactory = composedOptions(ctx, "none").toolsetFactory as ResearchToolsetFactory;

    const toolset = toolsetFactory({
      availability: {
        searchMode: "none",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: false,
      },
    });

    expect(toolset.tools.definitions().map((definition) => definition.function.name)).toEqual(
      expected,
    );
  });
});
