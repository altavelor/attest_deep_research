import { ThinkingResearchStrategy } from "@application/use-cases/research/strategies/ThinkingResearchStrategy";
import type {
  ResearchExecutionContext,
  ResearchStrategyDeps,
} from "@application/use-cases/research/strategies/ResearchStrategy";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { NoteToolService } from "@adapters/research-tools";
import type { VaultWriter } from "@application/ports";
import { createDocumentImageResolver } from "@apps/obsidian/composition/mediaFactory";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import type { ModelRoundResult } from "@core/agent";
import { researchModeRetrievalParameters } from "@core/research";
import { collectAsync } from "../support/async";
import { fixedNow } from "../support/factories";
import { fakePictureServices, PICTURE_BASE64 } from "../support/pictureServices";
import { FakeRetriever, scriptedModelRounds } from "../support/researchFakes";
import { MemoryContextFiles } from "../support/noteFakes";
import { fakePdfPages, pageFactsOf, PAGE_FINGERPRINT } from "../support/pdfPages";
import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import { jpegBytes } from "../support/imageBytes";
import { MemoryFileSystem } from "../support/memoryFileSystem";

const URL = "https://images.example.org/bridge.png";
const FENCE = '```attest-figure\n{"imageId": "img_1", "crop": [0.1, 0.2, 0.5, 0.4]}\n```';

function toolCall(name: string, args: Record<string, unknown>, id = "c1"): ModelRoundResult {
  return {
    items: [{ type: "toolCall", call: { id, name, arguments: args } }],
    stopReason: "tool_calls",
  };
}

function text(value: string): ModelRoundResult {
  return { items: [{ type: "text", text: value }], stopReason: "complete" };
}

function setup(modelRound: ReturnType<typeof scriptedModelRounds>, extra: object = {}) {
  const question = "What does the bridge look like?";
  const deps = {
    chatModelName: "m",
    chatOptions: {},
    modelRound,
    modelRoundFactory: () => modelRound,
    searchProvider: { search: async () => [] },
    retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
    evidenceLimit: 5,
    toolsetFactory: createResearchToolRegistry,
    toolsEnabled: true,
    toolCapabilities: {
      calls: true,
      choiceRequired: true,
      choiceSpecific: true,
      parallelCalls: true,
    },
    now: fixedNow,
    pictures: fakePictureServices(),
    ...extra,
  } as unknown as ResearchStrategyDeps;
  const ctx: ResearchExecutionContext = {
    request: {
      question,
      mode: "thinking",
      searchMode: "webOnly",
      includeContextDiagnostics: true,
    },
    question,
    searchMode: "webOnly",
    retrieval: researchModeRetrievalParameters("thinking"),
    policy: {
      strategy: "thinking",
      reason: "thinking-eligible",
      requiredTools: [],
      bootstrapChoice: { type: "auto" },
      parallelToolCalls: true,
      supportsSpecificChoice: true,
    },
  };
  return { deps, ctx };
}

describe("Thinking run with pictures", () => {
  it("draws an image offline and embeds the saved file in a new note", async () => {
    const vaultWriter: VaultWriter = {
      exists: vi.fn(async () => false),
      ensureFolder: vi.fn(async () => {}),
      createBinaryFile: vi.fn(async () => {}),
      createFile: vi.fn(async () => {}),
      modifyFile: vi.fn(),
      appendFile: vi.fn(),
      readFile: vi.fn(),
      trashFile: vi.fn(),
    };
    const noteTools = new NoteToolService({
      files: new MemoryContextFiles({}),
      extractors: [],
      writer: vaultWriter,
    });
    const path = "Illustrations/Bridge.svg";
    const modelRound = scriptedModelRounds((request, round) => {
      if (round === 1) {
        expect(request.tools?.some((tool) => tool.function.name === "save_vault_image")).toBe(true);
        return toolCall("save_vault_image", {
          path,
          drawing: { width: 120, height: 80, paths: [{ d: "M5 70 Q60 0 115 70" }] },
        });
      }
      if (round === 2) {
        const reply = request.messages.filter((message) => message.role === "tool").at(-1);
        const { embed } = JSON.parse(String(reply?.content));
        return toolCall(
          "create_note",
          { path: "Bridge.md", content: `# Bridge\n\n${embed}` },
          "c2",
        );
      }
      return text("Saved the drawing and embedded it in Bridge.md.");
    });
    const { deps, ctx } = setup(modelRound, { noteTools, vaultWriter, pictures: undefined });
    ctx.searchMode = "none";
    ctx.request.searchMode = "none";
    ctx.question = "Draw a bridge and put it in a new note.";
    ctx.request.question = ctx.question;

    await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));

    expect(vaultWriter.createBinaryFile).toHaveBeenCalledExactlyOnceWith(
      path,
      expect.any(Uint8Array),
      { overwrite: false },
    );
    expect(vaultWriter.createFile).toHaveBeenCalledExactlyOnceWith(
      "Bridge.md",
      "# Bridge\n\n![[Illustrations/Bridge.svg]]",
    );
  });

  it("delivers a viewed picture in the next message and places the figure with its crop", async () => {
    const modelRound = scriptedModelRounds((_request, index) =>
      index === 1
        ? toolCall("fetch_images", { urls: [URL], question: "What spans the river?" })
        : text(`The bridge:\n\n${FENCE}\n\nIt spans the river.`),
    );
    const { deps, ctx } = setup(modelRound);

    const events = await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    const tools = modelRound.requests[0]!.tools?.map((tool) => tool.function.name) ?? [];

    expect(tools).toContain("fetch_images");
    const delivery = modelRound.requests[1]!.messages.at(-1)!;
    expect(delivery).toMatchObject({
      role: "user",
      images: [{ handle: "img_1", mimeType: "image/png", base64: PICTURE_BASE64 }],
    });
    expect(delivery.content).toContain("not from the user");
    expect(delivery.content).toContain(
      "Your note about these pictures (not from the user): What spans the river?",
    );
    expect(complete.answer.answer).toContain("%%attest-artifact report-chart-1%%");
    expect(complete.answer.artifacts).toMatchObject([
      {
        type: "image-gallery",
        images: [{ fullUrl: URL, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 } }],
      },
    ]);
    const recorded = JSON.stringify([
      complete.answer,
      events.filter((event) => event.type === "tool-call-end"),
    ]);
    expect(recorded).not.toContain(PICTURE_BASE64);
    expect(
      complete.answer.contextDiagnostics?.thinking?.promptDeltas?.some((round) =>
        JSON.stringify(round).includes('"images":1'),
      ),
    ).toBe(true);
  });
  it("delivers the first pages of a scanned PDF without a request and places a cropped page that resolves", async () => {
    const fence = '```attest-figure\n{"imageId": "img_2", "crop": [0.1, 0.2, 0.5, 0.4]}\n```';
    const modelRound = scriptedModelRounds((_request, index) =>
      index === 1
        ? toolCall("read_note", { path: "Docs/scan.pdf" })
        : text(`Page two shows the plan:\n\n${fence}\n\nIt has two wings.`),
    );
    const pdf = fakePdfPages(pageFactsOf(3, [1, 2, 3]));
    const noteTools = new NoteToolService({
      files: new MemoryContextFiles({ "Docs/scan.pdf": "" }),
      extractors: [{ supports: (path: string) => path.endsWith(".pdf"), extract: async () => [] }],
    });
    const { deps, ctx } = setup(modelRound, { noteTools, pdfPages: pdf });

    const events = await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");

    const delivery = modelRound.requests[1]!.messages.at(-1)!;
    expect(delivery.images?.map((image) => image.handle)).toEqual(["img_1", "img_2", "img_3"]);
    expect(delivery.content).toContain("img_2: Page 2, text-gap");
    const read = modelRound.requests[1]!.messages.find((message) => message.role === "tool")!;
    expect(JSON.parse(read.content as string).pagesNeedingPicture).toHaveLength(3);
    const [gallery] = complete.answer.artifacts ?? [];
    if (gallery?.type !== "image-gallery") throw new Error("no gallery");
    expect(gallery).toMatchObject({
      type: "image-gallery",
      images: [
        {
          vaultSource: {
            documentPath: "Docs/scan.pdf",
            locator: "render:2",
            contentHash: PAGE_FINGERPRINT,
          },
          crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
        },
      ],
    });
    const vaultSource = gallery.images[0]!.vaultSource!;
    const resolver = createDocumentImageResolver({} as CompositionContext, pdf.renderer);
    expect(
      await resolver.resolve(
        vaultSource.documentPath!,
        vaultSource.locator!,
        vaultSource.contentHash,
      ),
    ).toEqual({ format: "jpeg", data: new Uint8Array([2]) });
    expect(JSON.stringify([complete.answer, events])).not.toContain(PICTURE_BASE64);
    expect(pdf.renderer.release).toHaveBeenCalledOnce();
  });

  describe("with a PDF from the web", () => {
    const PDF_URL = "https://docs.example.com/scan.pdf";
    const pdf = {
      pages: 3,
      fileBytes: 900,
      noText: true as const,
      flagged: [1, 2, 3].map((page) => ({ page, reasons: ["text-gap" as const] })),
    };

    function run(options: { store: boolean }) {
      const fence = '```attest-figure\n{"imageId": "img_2", "crop": [0.1, 0.2, 0.5, 0.4]}\n```';
      const modelRound = scriptedModelRounds((_request, index) =>
        index === 1
          ? toolCall("fetch_url", { url: PDF_URL })
          : text(`Page two shows the plan:\n\n${fence}\n\nIt has two wings.`),
      );
      const fileSystem = new MemoryFileSystem();
      const renderer = {
        release: vi.fn(),
        render: vi.fn(async (_source: unknown, _page: number) => ({
          ok: true as const,
          bytes: jpegBytes(8, 8, 50),
          format: "jpeg" as const,
          width: 8,
          height: 8,
        })),
      };
      const fetchPage = vi.fn(async (url: string, _options?: unknown) => ({
        ok: true as const,
        url,
        finalUrl: url,
        content:
          "[page 1]\n(no text layer)\n\n[page 2]\n(no text layer)\n\n[page 3]\n(no text layer)",
        contentType: "application/pdf",
        bytes: 900,
        truncated: false,
        redirects: [],
        pdf,
      }));
      const store = new FileChatImageStore({ fileSystem });
      const { deps, ctx } = setup(modelRound, {
        searchProvider: { search: async () => [], fetchPage },
        pdfPages: { renderer, inspector: { inspect: vi.fn() } },
        pageRenderer: renderer,
        pdfResponseBytes: 5_000,
        ...(options.store ? { chatImages: { store, owner: { kind: "chat", id: "chat-1" } } } : {}),
      });
      return { modelRound, deps, ctx, fileSystem, renderer, fetchPage };
    }

    it("delivers the pages of a scan, stores the page the answer places and shows it from the chat folder", async () => {
      const { modelRound, deps, ctx, fileSystem, renderer, fetchPage } = run({ store: true });

      const events = await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
      const complete = events.find((event) => event.type === "complete");
      if (complete?.type !== "complete") throw new Error("no completion");

      expect(fetchPage.mock.calls[0]![1]).toMatchObject({
        maxPdfResponseBytes: 5_000,
        acceptNoText: true,
      });
      const delivery = modelRound.requests[1]!.messages.at(-1)!;
      expect(delivery.images?.map((image) => image.handle)).toEqual(["img_1", "img_2", "img_3"]);
      expect(renderer.render.mock.calls.slice(0, 3).map(([source]) => source)).toEqual(
        Array.from({ length: 3 }, () => ({ kind: "web", url: PDF_URL, fileBytes: 900 })),
      );
      const [gallery] = complete.answer.artifacts ?? [];
      if (gallery?.type !== "image-gallery") throw new Error("no gallery");
      const [image] = gallery.images;
      expect(image).toMatchObject({
        chatImage: expect.stringMatching(/^p[0-9a-f]{32}$/),
        crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
        sourceUrl: PDF_URL,
      });
      expect(image).not.toHaveProperty("fullUrl");
      expect(fileSystem.filePaths()).toEqual([
        `.attest/chat-images/chat-1/${image!.chatImage}.jpg`,
      ]);
      expect(renderer.release).toHaveBeenCalledOnce();
      expect(JSON.stringify([complete.answer, events])).not.toContain(PICTURE_BASE64);
    });

    it("leaves a placed page out when the run has no store to keep it in", async () => {
      const { deps, ctx } = run({ store: false });

      const events = await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
      const complete = events.find((event) => event.type === "complete");
      if (complete?.type !== "complete") throw new Error("no completion");

      expect(complete.answer.artifacts ?? []).toEqual([]);
      expect(complete.answer.answer).not.toContain("attest-figure");
    });
  });
});
