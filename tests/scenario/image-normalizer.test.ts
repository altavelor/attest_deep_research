import { vi } from "vitest";

import { CanvasImageNormalizer } from "@apps/obsidian/imageCodec";
import type { ImageCodec } from "@apps/obsidian/imageCodec";
import { WIRE_IMAGE_MAX_BYTES } from "@core/media";
import { avifBytes, jpegBytes, pngBytes } from "../support/imageBytes";

function fakeCodec(options: {
  decoded?: { width: number; height: number };
  decodeError?: Error;
  encodedSizes?: number[];
}) {
  const sizes = [...(options.encodedSizes ?? [10])];
  const draw = vi.fn(async (width: number, height: number) => ({ width, height }));
  const decode = vi.fn(async () => {
    if (options.decodeError) throw options.decodeError;
    return { width: options.decoded?.width ?? 4000, height: options.decoded?.height ?? 2000, draw };
  });
  const encode = vi.fn<ImageCodec["encode"]>(async () =>
    new Uint8Array(sizes.shift() ?? 10).fill(7),
  );
  const codec: ImageCodec = { decode, encode };
  return { codec, decode, draw, encode };
}

describe("CanvasImageNormalizer", () => {
  it("keeps a small JPEG untouched and scales an AVIF through the codec", async () => {
    const kept = fakeCodec({});
    const jpeg = jpegBytes(800, 600);
    const keptResult = await new CanvasImageNormalizer(kept.codec).prepare({
      bytes: jpeg,
      format: "jpeg",
    });
    expect(keptResult).toEqual({
      ok: true,
      image: {
        mimeType: "image/jpeg",
        base64: btoa(String.fromCharCode(...jpeg)),
        width: 800,
        height: 600,
        byteLength: jpeg.byteLength,
      },
    });
    expect(kept.decode).not.toHaveBeenCalled();

    const converted = fakeCodec({ encodedSizes: [3] });
    const avifResult = await new CanvasImageNormalizer(converted.codec).prepare({
      bytes: avifBytes(4000, 2000),
      format: "avif",
    });
    expect(converted.draw).toHaveBeenCalledWith(1600, 800);
    expect(converted.encode).toHaveBeenCalledWith({ width: 1600, height: 800 }, "image/jpeg", 0.85);
    expect(avifResult).toEqual({
      ok: true,
      image: {
        mimeType: "image/jpeg",
        base64: btoa("\u0007\u0007\u0007"),
        width: 1600,
        height: 800,
        byteLength: 3,
      },
    });
  });

  it("retries an oversized result as JPEG once and refuses what cannot be decoded or bounded", async () => {
    const over = WIRE_IMAGE_MAX_BYTES + 1;
    const retried = fakeCodec({ encodedSizes: [over, 5] });
    const retriedResult = await new CanvasImageNormalizer(retried.codec).prepare({
      bytes: pngBytes(4000, 2000),
      format: "png",
    });
    expect(retried.encode.mock.calls.map(([, mimeType, quality]) => [mimeType, quality])).toEqual([
      ["image/png", 0.85],
      ["image/jpeg", 0.7],
    ]);
    expect(retriedResult).toMatchObject({
      ok: true,
      image: { mimeType: "image/jpeg", byteLength: 5 },
    });

    const prepare = (codec: ImageCodec, source: Parameters<CanvasImageNormalizer["prepare"]>[0]) =>
      new CanvasImageNormalizer(codec).prepare(source);
    const png = pngBytes(4000, 2000);
    expect([
      await prepare(fakeCodec({ encodedSizes: [over, over] }).codec, { bytes: png, format: "png" }),
      await prepare(fakeCodec({ decodeError: new Error("bad") }).codec, {
        bytes: png,
        format: "png",
      }),
      await prepare(fakeCodec({ decoded: { width: 9000, height: 9000 } }).codec, {
        bytes: png,
        format: "png",
      }),
      await prepare(fakeCodec({}).codec, { bytes: new Uint8Array(30), format: "png" }),
    ]).toEqual([
      {
        ok: false,
        code: "image-too-large",
        message: "The image is too large even after compression.",
      },
      { ok: false, code: "image-undecodable", message: "The image could not be decoded." },
      { ok: false, code: "image-too-large", message: "The image has more pixels than allowed." },
      {
        ok: false,
        code: "image-undecodable",
        message: "The image header does not state a size.",
      },
    ]);

    const controller = new AbortController();
    controller.abort();
    await expect(
      new CanvasImageNormalizer(fakeCodec({}).codec).prepare(
        { bytes: png, format: "png" },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();
  });
});
