import { vi } from "vitest";

import { TFile } from "obsidian";

import {
  createChatFileServices,
  createImageDownloader,
  createPictureLoader,
  createPictureServices,
} from "@apps/obsidian/composition/imageFactory";
import { IMAGE_EXTRACTION_LIMITS, vaultFileFingerprint, type ImageCandidate } from "@core/media";
import type { ImageDownloader } from "@application/ports";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { pngBytes } from "../support/imageBytes";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { settle } from "../support/async";

const transport = vi.hoisted(() => vi.fn());

const embedded = vi.hoisted(() => vi.fn());

vi.mock("@apps/obsidian/obsidianFetch", () => ({ obsidianRequestFetch: transport }));
vi.mock("@apps/obsidian/composition/mediaFactory", () => ({
  createDocumentImageResolver: () => ({ resolve: embedded }),
}));

describe("createImageDownloader", () => {
  it("sends every download through the Obsidian transport under one shared concurrency limit", async () => {
    const pending: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    transport.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          pending.push(() => {
            active -= 1;
            resolve(new Response(pngBytes(64, 64), { headers: { "content-type": "image/png" } }));
          });
        }),
    );
    const downloader = createImageDownloader({} as CompositionContext);

    const downloads = Array.from({ length: 6 }, (_, index) =>
      downloader.download(`https://host${index}.example.com/a.png`),
    );
    await settle();
    expect(pending).toHaveLength(4);
    while (pending.length > 0) {
      pending.shift()?.();
      await settle();
    }
    const results = await Promise.all(downloads);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(peak).toBe(4);
    expect(transport).toHaveBeenCalledTimes(6);
    expect(transport.mock.calls[0]?.[1]).toMatchObject({
      headers: { accept: expect.stringContaining("image/avif") },
      redirect: "manual",
    });
  });
});

describe("createPictureServices", () => {
  it("shares one throttle between the loader and the downloader it returns", async () => {
    const pending: Array<() => void> = [];
    transport.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(() =>
            resolve(new Response(pngBytes(64, 64), { headers: { "content-type": "image/png" } })),
          );
        }),
    );
    const { loader, downloader } = createPictureServices({} as CompositionContext);
    const candidate = (id: number): ImageCandidate => ({
      id: `c${id}`,
      origin: "page",
      fullUrl: `https://host${id}.example.com/a.png`,
      alt: "",
      sourceUrl: "https://example.com/",
      sourceLabel: "Example",
    });

    const loads = [0, 1, 2].map((id) => loader.load(candidate(id)));
    const downloads = [3, 4, 5].map((id) => downloader.download(candidate(id).fullUrl!));
    await settle();
    expect(pending).toHaveLength(4);
    while (pending.length > 0) {
      pending.shift()?.();
      await settle();
    }

    expect((await Promise.all([...loads, ...downloads])).every((result) => result.ok)).toBe(true);
  });
});

describe("createPictureLoader", () => {
  const linked = (path: string, size: number, mtime: number): TFile =>
    Object.assign(Object.create(TFile.prototype) as TFile, {
      path,
      stat: { size, mtime, ctime: 0 },
    });
  const candidate = (overrides: Partial<ImageCandidate>): ImageCandidate => ({
    id: "c",
    origin: "document",
    alt: "",
    sourceUrl: "Notes/a.md",
    sourceLabel: "a",
    ...overrides,
  });
  const vault = (files: Record<string, TFile>) =>
    ({
      app: {
        vault: {
          getAbstractFileByPath: (path: string) => files[path],
          readBinary: async () => new Uint8Array([7, 8]).buffer,
        },
      },
    }) as unknown as CompositionContext;
  const downloader = (): ImageDownloader => ({
    download: vi.fn(async (url: string) =>
      url.includes("missing")
        ? {
            ok: false as const,
            code: "image-download-failed" as const,
            message: "gone",
            retryable: true,
          }
        : {
            ok: true as const,
            image: {
              bytes: new Uint8Array([1]),
              format: "png" as const,
              width: 3,
              height: 2,
              finalUrl: url,
            },
          },
    ),
  });

  it("downloads a web candidate by its full address and passes a failure through", async () => {
    const web = downloader();
    const loader = createPictureLoader(vault({}), web);
    const signal = new AbortController().signal;

    const loaded = await loader.load(
      candidate({
        fullUrl: "https://a.example.org/full.png",
        thumbnailUrl: "https://a.example.org/t.png",
      }),
      { signal },
    );
    const failed = await loader.load(
      candidate({ thumbnailUrl: "https://a.example.org/missing.png" }),
    );
    const none = await loader.load(candidate({}));

    expect(web.download).toHaveBeenNthCalledWith(1, "https://a.example.org/full.png", { signal });
    expect(loaded).toEqual({
      ok: true,
      bytes: new Uint8Array([1]),
      format: "png",
      width: 3,
      height: 2,
    });
    expect(failed).toEqual({
      ok: false,
      code: "image-download-failed",
      message: "gone",
      retryable: true,
    });
    expect(none).toMatchObject({ ok: false, code: "image-url-not-allowed" });
  });

  it("reads vault images by what each is, and refuses an unsafe path, a stale or unstamped file and a document that lost its image", async () => {
    const limit = IMAGE_EXTRACTION_LIMITS.maxTotalEncodedBytes;
    const stamped = (size = 2) => vaultFileFingerprint(size, 5);
    const files = {
      "Pics/a.PNG": linked("Pics/a.PNG", 2, 5),
      "Pics/b.txt": linked("Pics/b.txt", 2, 5),
      "Pics/edge.png": linked("Pics/edge.png", limit, 5),
      "Pics/big.png": linked("Pics/big.png", limit + 1, 5),
      "../x.png": linked("../x.png", 2, 5),
      ".attest/x.png": linked(".attest/x.png", 2, 5),
      "/abs.png": linked("/abs.png", 2, 5),
    };
    const context = vault(files);
    const getFile = vi.spyOn(context.app.vault, "getAbstractFileByPath");
    const loader = createPictureLoader(context, downloader());
    const linkedSource = (documentPath: string, contentHash?: string) =>
      candidate({
        vaultSource: { documentPath, locator: "file", ...(contentHash ? { contentHash } : {}) },
      });
    const gone = "The image is no longer available in the vault.";

    const read = await loader.load(linkedSource("Pics/a.PNG", stamped()));
    const edge = await loader.load(linkedSource("Pics/edge.png", stamped(limit)));
    const refused = [
      await loader.load(linkedSource("Pics/a.PNG", vaultFileFingerprint(2, 6))),
      await loader.load(linkedSource("Pics/a.PNG")),
      await loader.load(linkedSource("Pics/none.png", stamped())),
    ];
    const callsBeforeUnsafe = getFile.mock.calls.length;
    const unsafe = [];
    for (const path of ["../x.png", ".attest/x.png", "/abs.png"]) {
      unsafe.push(await loader.load(linkedSource(path, stamped())));
    }
    const callsAfterUnsafe = getFile.mock.calls.length;
    const text = await loader.load(linkedSource("Pics/b.txt", stamped()));
    const big = await loader.load(linkedSource("Pics/big.png", stamped(limit + 1)));
    embedded.mockResolvedValueOnce({ format: "jpeg", data: new Uint8Array([9]) });
    embedded.mockResolvedValueOnce(undefined);
    const embeddedSource = candidate({
      vaultSource: { documentPath: "Notes/a.md", locator: "embedded:1", contentHash: "h" },
    });
    const found = await loader.load(embeddedSource);
    const lost = await loader.load(embeddedSource);

    expect(read).toEqual({ ok: true, bytes: new Uint8Array([7, 8]), format: "png" });
    expect(edge).toMatchObject({ ok: true, format: "png" });
    for (const result of [...refused, ...unsafe, lost]) {
      expect(result).toEqual({
        ok: false,
        code: "image-download-failed",
        message: gone,
        retryable: false,
      });
    }
    expect(callsAfterUnsafe).toBe(callsBeforeUnsafe);
    expect(text).toMatchObject({
      ok: false,
      code: "image-unsupported-format",
      message: "The file is not an image format the model can view.",
    });
    expect(big).toMatchObject({
      ok: false,
      code: "image-too-large",
      message: "The image file is larger than the plugin reads.",
    });
    expect(embedded).toHaveBeenCalledWith("Notes/a.md", "embedded:1", "h");
    expect(found).toEqual({ ok: true, bytes: new Uint8Array([9]), format: "jpeg" });
  });
  it("renders a PDF page through the page renderer with its fingerprint and reports a refusal", async () => {
    const render = vi.fn(async (_source: unknown, page: number) =>
      page === 2
        ? {
            ok: true as const,
            bytes: new Uint8Array([5]),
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
    const loader = createPictureLoader(vault({}), downloader(), { render });
    const page = (path: string, number: number) =>
      candidate({
        vaultSource: { documentPath: path, locator: `render:${number}`, contentHash: "stat:9:1" },
      });
    const signal = new AbortController().signal;

    const drawn = await loader.load(page("Docs/scan.pdf", 2), { signal });
    const changed = await loader.load(page("Docs/scan.pdf", 3));
    const unsafe = await loader.load(page("../scan.pdf", 2));
    const unbuilt = await createPictureLoader(vault({}), downloader()).load(page("Docs/a.pdf", 2));
    const web = await loader.load(
      candidate({
        origin: "page",
        pageRender: { url: "https://docs.example.com/r.pdf", fileBytes: 900, page: 2 },
      }),
      { signal },
    );
    const stopped = new AbortController();
    stopped.abort(new Error("stopped"));
    await expect(loader.load(page("Docs/scan.pdf", 2), { signal: stopped.signal })).rejects.toThrow(
      "stopped",
    );

    expect(render).toHaveBeenNthCalledWith(
      1,
      { kind: "vault", path: "Docs/scan.pdf", contentHash: "stat:9:1" },
      2,
      { signal },
    );
    expect(drawn).toEqual({
      ok: true,
      bytes: new Uint8Array([5]),
      format: "jpeg",
      width: 600,
      height: 800,
    });
    expect(changed).toEqual({
      ok: false,
      code: "image-download-failed",
      message: "The PDF changed after its pages were listed.",
      retryable: false,
    });
    expect(web).toMatchObject({ ok: true, bytes: new Uint8Array([5]) });
    expect(render).toHaveBeenCalledTimes(4);
    expect(render).toHaveBeenNthCalledWith(
      3,
      { kind: "web", url: "https://docs.example.com/r.pdf", fileBytes: 900 },
      2,
      { signal },
    );
    for (const refused of [unsafe, unbuilt]) {
      expect(refused).toMatchObject({ ok: false, code: "image-download-failed" });
    }
  });
});

describe("createChatFileServices", () => {
  it("queues the sweep of earlier pending folders before the first save and keeps chat folders", async () => {
    const fileSystem = new MemoryFileSystem();
    await fileSystem.writeText(".attest/chat-files-pending/session-1/old.bin", "old");
    await fileSystem.writeText(".attest/chat-images-pending/session-1/old.png", "old");
    await fileSystem.writeText(".attest/chat-files/chat-1/kept.bin", "kept");
    const onWarning = vi.fn();

    const { files } = createChatFileServices(fileSystem, true, onWarning);
    const owner = { kind: "pending" as const, sessionId: "session-1" };
    expect(await files.save(owner, "big", "a.md", new Uint8Array(16 * 1024 * 1024 + 1))).toBe(
      false,
    );
    expect(await files.save(owner, "new", "a.md", new Uint8Array([1]))).toBe(true);
    await settle();

    expect(fileSystem.filePaths()).toEqual([
      ".attest/chat-files-pending/session-1/new.bin",
      ".attest/chat-files-pending/session-1/new.json",
      ".attest/chat-files/chat-1/kept.bin",
    ]);
    expect(onWarning).not.toHaveBeenCalled();
  });
});

describe("a reload of the plugin", () => {
  it("holds its sweep until a move of the earlier instance ends", async () => {
    vi.stubGlobal("window", {});
    const fileSystem = new MemoryFileSystem();
    const earlier = createChatFileServices(fileSystem, false, vi.fn());
    const owner = { kind: "pending" as const, sessionId: "session-1" };
    await earlier.files.save(owner, "one", "a.md", new Uint8Array([1]));
    const rename = fileSystem.rename.bind(fileSystem);
    let release!: () => void;
    fileSystem.rename = async (from, to) => {
      await new Promise<void>((resolve) => (release = resolve));
      fileSystem.rename = rename;
      await rename(from, to);
    };
    const move = earlier.lifecycle.adopt("session-1", "chat-1");
    await settle();

    const later = createChatFileServices(fileSystem, false, vi.fn());
    await settle();
    release();
    await move;
    await later.files.list(owner);

    expect(fileSystem.filePaths()).toEqual([
      ".attest/chat-files/chat-1/one.bin",
      ".attest/chat-files/chat-1/one.json",
    ]);
    vi.unstubAllGlobals();
  });
});
