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
  const loader = {
    load: vi.fn(async (picked: ImageCandidate): Promise<PictureLoadResult> => {
      return (
        options.failing?.[picked.id] ?? {
          ok: true,
          bytes: new Uint8Array([1]),
          format: "png",
        }
      );
    }),
  };
  const normalizer = {
    prepare: vi.fn(async () => ({
      ok: true as const,
      image: {
        mimeType: "image/png" as const,
        base64: "AAAA",
        width: 40,
        height: 30,
        byteLength: 3,
      },
    })),
  };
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

  it("reports a picture that a parallel call used up as refused, not delivered", async () => {
    const { artifacts, queue, run } = setup({ limit: 1 });
    const [a, b] = artifacts.register([candidate("a"), candidate("b")]);
    Object.defineProperty(queue, "remaining", { get: () => 2 });

    const output = valueOf(await run({ imageIds: [a!.handle, b!.handle] }));

    expect(output.delivered.map((item) => item.imageId)).toEqual([a!.handle]);
    expect(output.failed).toMatchObject([{ imageId: b!.handle, code: "picture-limit" }]);
  });

  it("refuses more than four items at parse, refuses addresses where the web is closed and stops on cancel", async () => {
    const { run, loader } = setup({ addresses: false });
    const controller = new AbortController();
    controller.abort();

    const tooMany = await run({
      imageIds: ["a", "b", "c"],
      urls: ["https://x.example.org/1.png", "https://x.example.org/2.png"],
    });
    const closed = valueOf(await run({ urls: ["https://x.example.org/1.png"] }));
    const cancelled = await run({ imageIds: ["img_1"] }, controller.signal);

    expect(tooMany).toMatchObject({ ok: false, error: { code: "too-many-images" } });
    expect(closed.failed[0]).toMatchObject({ code: "image-url-not-allowed" });
    expect(cancelled).toMatchObject({ ok: false, error: { code: "fetch-images-cancelled" } });
    expect(loader.load).not.toHaveBeenCalled();
  });
});
