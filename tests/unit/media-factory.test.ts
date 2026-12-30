import { describe, expect, it, vi } from "vitest";

import {
  createDocumentImageLookup,
  createDocumentImageResolver,
  createImageSearchRegistry,
} from "@apps/obsidian/composition/mediaFactory";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import type { DocumentImageManifestEntry } from "@application/ports";

function context(): CompositionContext {
  return {
    app: {
      vault: { getAbstractFileByPath: vi.fn(() => null) },
      metadataCache: { getFirstLinkpathDest: vi.fn() },
    },
    getSettings: () => ({ webSources: [] }),
  } as unknown as CompositionContext;
}

function entry(overrides: Partial<DocumentImageManifestEntry>): DocumentImageManifestEntry {
  return {
    documentPath: "Research/vision-notes.md",
    contentHash: "content-hash",
    format: "png",
    locator: "image:0",
    alt: "Vision diagram",
    ...overrides,
  };
}

describe("createDocumentImageLookup", () => {
  it("lists the described, positioned images of one document and rejects unsafe formats and linked paths", async () => {
    const indexImages = {
      listDocumentImages: vi.fn(async () => [
        entry({
          description: "Vision diagram near the intro",
          descriptionSource: "context",
          position: { kind: "offset", at: 42 },
        }),
        entry({ locator: "link:Assets/chart.png", alt: "Vision chart" }),
        entry({ locator: "zip:word/media/image1.png", alt: "Embedded" }),
        entry({ format: "svg", locator: "image:1" }),
        entry({ locator: "link:../secret.png" }),
      ]),
    };

    const candidates = await createDocumentImageLookup(
      context(),
      indexImages,
    )("Research/vision-notes.md");

    expect(indexImages.listDocumentImages).toHaveBeenCalledWith("Research/vision-notes.md");
    expect(candidates).toEqual([
      expect.objectContaining({
        id: "vault:Research/vision-notes.md#image:0",
        description: "Vision diagram near the intro",
        descriptionSource: "context",
        position: { kind: "offset", at: 42 },
      }),
      expect.objectContaining({
        id: "vault:Research/vision-notes.md#link:Assets/chart.png",
        vaultSource: expect.objectContaining({ documentPath: "Assets/chart.png", locator: "file" }),
      }),
      expect.objectContaining({
        id: "vault:Research/vision-notes.md#zip:word/media/image1.png",
        vaultSource: {
          documentPath: "Research/vision-notes.md",
          locator: "zip:word/media/image1.png",
          contentHash: "content-hash",
        },
      }),
    ]);
  });

  it("returns nothing for an unsafe path or an unavailable manifest", async () => {
    const listDocumentImages = vi.fn(async () => {
      throw new Error("manifest unavailable");
    });
    const lookup = createDocumentImageLookup(context(), { listDocumentImages });

    await expect(lookup("Research/vision-notes.md")).resolves.toEqual([]);
    await expect(lookup("../outside.md")).resolves.toEqual([]);
    expect(listDocumentImages).toHaveBeenCalledOnce();
  });
});

describe("createImageSearchRegistry", () => {
  it("omits image search when every configured source is inactive", () => {
    const ctx = context();
    ctx.getSettings = () =>
      ({
        webSources: [{ sourceId: "wikimedia-commons", activation: "off", credentials: {} }],
      }) as ReturnType<CompositionContext["getSettings"]>;

    expect(createImageSearchRegistry(ctx)).toBeUndefined();
  });

  it("exposes each active image source configured for the run", () => {
    const ctx = context();
    ctx.getSettings = () =>
      ({
        webSources: [
          { sourceId: "wikimedia-commons", activation: "always", credentials: {} },
          { sourceId: "openverse", activation: "always", credentials: {} },
          {
            sourceId: "brave",
            activation: "always",
            credentials: { apiKey: "key" },
            imageSearchEnabled: true,
          },
        ],
      }) as ReturnType<CompositionContext["getSettings"]>;

    expect(
      createImageSearchRegistry(ctx)
        ?.enabledImageSources()
        .map((source) => source.descriptor.id),
    ).toEqual(["wikimedia-commons", "openverse", "brave"]);
  });
});

describe("createDocumentImageResolver", () => {
  it("draws a page locator through the renderer with the file fingerprint and never reads the PDF itself", async () => {
    const render = vi.fn(async (_source: unknown, page: number) =>
      page === 1
        ? {
            ok: true as const,
            bytes: new Uint8Array([4]),
            format: "jpeg" as const,
            width: 600,
            height: 800,
          }
        : {
            ok: false as const,
            code: "document-changed" as const,
            message: "The PDF changed after its pages were listed.",
          },
    );
    const ctx = context();
    const resolver = createDocumentImageResolver(ctx, { render });

    const drawn = await resolver.resolve("Docs/scan.pdf", "render:1", "stat:9:1");
    const changed = await resolver.resolve("Docs/scan.pdf", "render:2", "stat:9:1");
    const unsafe = await resolver.resolve("../scan.pdf", "render:1", "stat:9:1");
    const unbuilt = await createDocumentImageResolver(ctx, undefined).resolve(
      "Docs/scan.pdf",
      "render:1",
    );

    expect(render).toHaveBeenNthCalledWith(
      1,
      { kind: "vault", path: "Docs/scan.pdf", contentHash: "stat:9:1" },
      1,
    );
    expect(drawn).toEqual({ format: "jpeg", data: new Uint8Array([4]) });
    expect([changed, unsafe, unbuilt]).toEqual([undefined, undefined, undefined]);
    expect(render).toHaveBeenCalledTimes(2);
    expect(ctx.app.vault.getAbstractFileByPath).not.toHaveBeenCalled();
  });
});
