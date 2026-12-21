import { describe, expect, it, vi } from "vitest";

import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import {
  FetchImagesTool,
  type FetchImagesOutput,
} from "@adapters/research-tools/media/FetchImagesTool";
import type { ToolExecution } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import type { PictureLoadResult, PictureServices } from "@application/ports";
import { ImageDeliveryQueue } from "@application/research";
import { fakePictureServices } from "../support/pictureServices";

const candidate = (id: string, overrides: Partial<ImageCandidate> = {}): ImageCandidate => ({
  id,
  origin: "page",
  fullUrl: `https://example.com/${id}.png`,
  alt: `Alt ${id}`,
  description: `Described ${id}`,
  sourceUrl: `https://example.com/page/${id}`,
  sourceLabel: "Example",
  ...overrides,
});

function setup(
  options: {
    limit?: number;
    addresses?: boolean;
    failing?: Record<string, PictureLoadResult>;
  } = {},
) {
  const artifacts = new AnswerArtifactRegistry();
  const queue = new ImageDeliveryQueue(options.limit ?? 12);
  const { loader, normalizer } = fakePictureServices(options.failing);
  const pictures: PictureServices & { queue: ImageDeliveryQueue } = {
    queue,
    loader,
    normalizer,
    downloader: { download: vi.fn() },
  };
  const tool = new FetchImagesTool({ artifacts, pictures, addresses: options.addresses ?? true });
  const run = async (input: Record<string, unknown>, signal = new AbortController().signal) => {
    const parsed = tool.parseInput(input);
    if (!parsed.ok) return parsed;
    return tool.execute(parsed.value, { callId: "c", signal, emit: () => {} });
  };
  return { artifacts, queue, loader, run };
}

function valueOf(result: ToolExecution<FetchImagesOutput> | { ok: false }): FetchImagesOutput {
  if (!result.ok || !("value" in result)) throw new Error("expected a value");
  return result.value;
}

describe("fetch_images", () => {
  it("delivers handles and a fetched address, giving the address a handle only after its download", async () => {
    const { artifacts, queue, run } = setup();
    const [first] = artifacts.register([candidate("a")]);
    const pin = vi.spyOn(artifacts, "pin");

    const output = valueOf(
      await run({
        imageIds: [first!.handle],
        urls: ["https://images.example.org/b.png#frag"],
        question: "What is shown?",
      }),
    );

    expect(output).toEqual({
      delivered: [
        { imageId: "img_1", width: 40, height: 30 },
        { imageId: "img_2", width: 40, height: 30 },
      ],
      failed: [],
      note: "The pictures arrive in the next message.",
    });
    expect(artifacts.resolve("img_2")?.fullUrl).toBe("https://images.example.org/b.png");
    expect(pin.mock.calls.map(([handle]) => handle)).toEqual(["img_1", "img_2"]);
    const message = queue.take()!;
    expect(message.images?.map((part) => part.handle)).toEqual(["img_1", "img_2"]);
    expect(message.content).toContain("img_1: Described a");
    expect(JSON.stringify(output)).not.toContain("AAAA");
  });

  it("fails each item on its own with its code and message while the others are delivered", async () => {
    const { artifacts, queue, loader, run } = setup({
      limit: 3,
      failing: {
        "url:https://broken.example.org/x.png": {
          ok: false,
          code: "image-download-failed",
          message: "The server answered 503.",
          retryable: true,
        },
      },
    });
    const [good, c, d, e] = artifacts.register(["a", "c", "d", "e"].map((id) => candidate(id)));

    const first = valueOf(
      await run({
        imageIds: [good!.handle, "img_99"],
        urls: ["https://192.168.0.5/private.png", "https://broken.example.org/x.png"],
      }),
    );
    const second = valueOf(
      await run({
        imageIds: [c!.handle, d!.handle, e!.handle],
        urls: ["http://images.example.org/plain.png"],
      }),
    );

    expect(first.delivered.map((item) => item.imageId)).toEqual([good!.handle]);
    expect(first.failed).toEqual([
      {
        imageId: "img_99",
        code: "unknown-image-id",
        message: "img_99 is not an image handle of this run; use an imageId from a tool result.",
        retryable: false,
      },
      {
        url: "https://192.168.0.5/private.png",
        code: "image-url-not-allowed",
        message: "The URL is not allowed (non-public-address).",
        retryable: false,
      },
      {
        url: "https://broken.example.org/x.png",
        code: "image-download-failed",
        message: "The server answered 503.",
        retryable: true,
      },
    ]);
    expect(artifacts.resolve("img_5")).toBeUndefined();
    expect(second.delivered.map((item) => item.imageId)).toEqual([c!.handle, d!.handle]);
    expect(second.failed).toEqual([
      {
        imageId: e!.handle,
        code: "picture-limit",
        message: "This run has no pictures left to view.",
        retryable: false,
      },
      {
        url: "http://images.example.org/plain.png",
        code: "image-url-not-allowed",
        message: "The image address is not allowed (insecure-protocol).",
        retryable: false,
      },
    ]);
    expect(queue.remaining).toBe(0);
    expect(loader.load).toHaveBeenCalledTimes(4);
  });

  it("splits the cap between two parallel calls without delivering more than it holds", async () => {
    const { artifacts, queue, run } = setup({ limit: 2 });
    const [a, b, c, d] = artifacts.register(["a", "b", "c", "d"].map((id) => candidate(id)));

    const [first, second] = await Promise.all([
      run({ imageIds: [a!.handle, b!.handle] }),
      run({ imageIds: [c!.handle, d!.handle] }),
    ]).then((results) => results.map(valueOf));

    expect(first.delivered.map((item) => item.imageId)).toEqual([a!.handle, b!.handle]);
    expect(first.failed).toEqual([]);
    expect(second.delivered).toEqual([]);
    expect(second.failed.map((item) => [item.imageId, item.code])).toEqual([
      [c!.handle, "picture-limit"],
      [d!.handle, "picture-limit"],
    ]);
    expect(queue.remaining).toBe(0);
    expect(queue.take()?.images?.map((part) => part.handle)).toEqual([a!.handle, b!.handle]);
  });

  it("does not load or queue a picture already in view again and loads a failed one afresh", async () => {
    const down = "url:https://flaky.example.org/x.png";
    const { artifacts, queue, loader, run } = setup({ limit: 3 });
    const [a, b] = artifacts.register([
      candidate("a"),
      candidate("b", { description: undefined, alt: "Bridge\u202e" }),
    ]);

    const one = valueOf(await run({ imageIds: [a!.handle] }));
    const firstMessage = queue.take();
    const two = valueOf(await run({ imageIds: [a!.handle, b!.handle] }));
    const secondMessage = queue.take();
    const only = valueOf(await run({ imageIds: [a!.handle] }));
    loader.load.mockResolvedValueOnce({
      ok: false,
      code: "image-download-failed",
      message: "The server answered 503.",
      retryable: true,
    });
    const failed = valueOf(await run({ urls: [down.slice(4)] }));
    const retried = valueOf(await run({ urls: [down.slice(4)] }));

    expect(one.delivered).toHaveLength(1);
    expect(firstMessage?.images?.map((part) => part.handle)).toEqual([a!.handle]);
    expect(two.delivered.map((item) => item.imageId)).toEqual([a!.handle, b!.handle]);
    expect(two.note).toBe(
      "The pictures arrive in the next message. The pictures already in view are not sent again.",
    );
    expect(secondMessage?.images?.map((part) => part.handle)).toEqual([b!.handle]);
    expect(secondMessage?.content).toContain(`${b!.handle}: Bridge\n`.trimEnd());
    expect(secondMessage?.content).not.toContain("\u202e");
    expect(only).toMatchObject({
      delivered: [{ imageId: a!.handle, width: 40, height: 30 }],
      note: "The pictures are already in view.",
    });
    expect(loader.load.mock.calls.map(([picked]) => picked.id)).toEqual(["a", "b", down, down]);
    expect(failed.failed[0]).toMatchObject({ code: "image-download-failed", retryable: true });
    expect(retried.delivered).toHaveLength(1);
    expect(queue.remaining).toBe(0);
  });

  it("loads once a picture that a handle and an address both name in one call", async () => {
    const { artifacts, queue, loader, run } = setup();
    const url = "https://images.example.org/dup.png";
    artifacts.register([candidate(`url:${url}`)]);

    const output = valueOf(await run({ imageIds: ["img_1"], urls: [url] }));

    expect(output.delivered.map((item) => item.imageId)).toEqual(["img_1"]);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(queue.remaining).toBe(11);
  });

  it("refuses a malformed call at parse with its code and message", () => {
    const handle = "h".repeat(64);
    const table: Array<[Record<string, unknown>, unknown]> = [
      [
        { imageIds: ["a"], extra: 1 },
        "unknown-property: fetch_images accepts imageIds, urls and question.",
      ],
      [{}, "no-images: Pass at least one imageId or url."],
      [
        { imageIds: ["a"], question: "q".repeat(301) },
        "invalid-input: imageIds and urls are lists of strings and question is a short text.",
      ],
      [
        { imageIds: [" "] },
        "invalid-input: imageIds and urls are lists of strings and question is a short text.",
      ],
      [
        { imageIds: ["h".repeat(65)] },
        "invalid-input: imageIds and urls are lists of strings and question is a short text.",
      ],
      [
        {
          imageIds: ["a", "b", "c"],
          urls: ["https://x.example.org/1.png", "https://x.example.org/2.png"],
        },
        "too-many-images: One call views at most 4 images in all; ask for the rest in a later call.",
      ],
      [{ imageIds: ["a", "a", "b"], urls: ["u"], question: ` ${"q".repeat(300)} ` }, "ok"],
      [{ imageIds: [handle] }, "ok"],
    ];
    const tool = new FetchImagesTool({} as never);

    const results = table.map(([input]) => {
      const parsed = tool.parseInput(input);
      return parsed.ok ? "ok" : `${parsed.error.code}: ${parsed.error.message}`;
    });
    const deduped = tool.parseInput({ imageIds: ["a", "a", "b"], urls: ["u"] });

    expect(results).toEqual(table.map(([, expected]) => expected));
    expect(deduped).toEqual({ ok: true, value: { imageIds: ["a", "b"], urls: ["u"] } });
  });

  it("refuses every unsafe or unusable address form before any request", async () => {
    const { loader, run } = setup();
    const table: Array<[string, string]> = [
      [
        "https://user:pw@images.example.org/a.png",
        "The URL is not allowed (credentials-not-allowed).",
      ],
      ["https://[::7f00:1]/a.png", "The image address is not allowed (non-public-address)."],
      ["https://[::ffff:7f00:1]/a.png", "The URL is not allowed (non-public-address)."],
      ["https://intranet/a.png", "The image address is not allowed (local-hostname)."],
      [
        "https://x.example.org/pic.php?id=1",
        "The image address is not allowed (unsupported-format).",
      ],
    ];

    const failures = [];
    for (const [url] of table) failures.push(valueOf(await run({ urls: [url] })).failed[0]);
    const punycode = valueOf(await run({ urls: ["https://xn--80ak6aa92e.com/a.png"] }));

    expect(failures.map((failure) => failure?.message)).toEqual(
      table.map(([, message]) => message),
    );
    expect(failures.every((failure) => failure?.code === "image-url-not-allowed")).toBe(true);
    expect(punycode.delivered).toHaveLength(1);
    expect(loader.load).toHaveBeenCalledTimes(1);
  });

  it("refuses addresses where the web is closed and queues nothing when cancelled mid-call", async () => {
    const closed = setup({ addresses: false });
    const open = setup();
    const [a, b] = open.artifacts.register([candidate("a"), candidate("b")]);
    const controller = new AbortController();
    open.loader.load.mockImplementationOnce(async () => ({
      ok: true,
      bytes: new Uint8Array([1]),
      format: "png",
    }));
    open.loader.load.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("Cancelled", "AbortError");
    });
    const before = controller.signal;
    const preAborted = new AbortController();
    preAborted.abort();

    const refused = valueOf(await closed.run({ urls: ["https://x.example.org/1.png"] }));
    const midCall = await open.run({ imageIds: [a!.handle, b!.handle] }, before);
    const early = await open.run({ imageIds: [a!.handle] }, preAborted.signal);

    expect(refused.failed[0]).toMatchObject({
      code: "image-url-not-allowed",
      message: "Images by address are not available in this search mode; use an imageId.",
    });
    for (const cancelled of [midCall, early]) {
      expect(cancelled).toMatchObject({
        ok: false,
        error: { code: "fetch-images-cancelled", message: "Viewing images was cancelled." },
      });
    }
    expect(open.queue.take()).toBeUndefined();
    expect(open.queue.remaining).toBe(12);
    expect(closed.loader.load).not.toHaveBeenCalled();
  });
});
