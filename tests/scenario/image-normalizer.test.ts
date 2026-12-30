import { vi } from "vitest";

import { CanvasImageNormalizer } from "@apps/obsidian/imageCodec";
import type { ImageCodec } from "@apps/obsidian/imageCodec";
import { WIRE_IMAGE_MAX_BYTES } from "@core/media";
import { avifBytes, jpegBytes, pngBytes, webpBytes } from "../support/imageBytes";

function fakeCodec(
  options: {
    decoded?: { width: number; height: number };
    decodeError?: Error;
    encodedSizes?: number[];
    onDecode?: () => void;
    onDraw?: () => void;
  } = {},
) {
  const sizes = [...(options.encodedSizes ?? [10])];
  const draw = vi.fn(async (width: number, height: number) => {
    options.onDraw?.();
    return { width, height };
  });
  const close = vi.fn();
  const decode = vi.fn(async () => {
    options.onDecode?.();
    if (options.decodeError) throw options.decodeError;
    return {
      width: options.decoded?.width ?? 4000,
      height: options.decoded?.height ?? 2000,
      draw,
      close,
    };
  });
  const encode = vi.fn<ImageCodec["encode"]>(async () =>
    new Uint8Array(sizes.shift() ?? 10).fill(7),
  );
  const release = vi.fn();
  const codec: ImageCodec = { decode, encode, release };
  return { codec, decode, draw, encode, close, release };
}

type Source = Parameters<CanvasImageNormalizer["prepare"]>[0];

function prepare(codec: ImageCodec, source: Source, signal?: AbortSignal) {
  return new CanvasImageNormalizer(codec).prepare(source, { signal });
}

describe("CanvasImageNormalizer", () => {
  it("redraws a picture that already fits when asked to, and writes a WebP as PNG", async () => {
    const { codec, encode } = fakeCodec({ decoded: { width: 800, height: 600 } });
    const redraw = (bytes: Uint8Array, format: "jpeg" | "webp") =>
      new CanvasImageNormalizer(codec).prepare({ bytes, format }, { reencode: true });

    expect(await redraw(jpegBytes(800, 600), "jpeg")).toMatchObject({
      ok: true,
      image: { mimeType: "image/jpeg", base64: btoa("\u0007".repeat(10)), byteLength: 10 },
    });
    expect(await redraw(webpBytes(800, 600), "webp")).toMatchObject({
      ok: true,
      image: { mimeType: "image/png", width: 800, height: 600 },
    });
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("keeps a small JPEG untouched and scales an AVIF through the codec", async () => {
    const kept = fakeCodec();
    const jpeg = jpegBytes(800, 600);
    expect(await prepare(kept.codec, { bytes: jpeg, format: "jpeg" })).toEqual({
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

    const hinted = await prepare(kept.codec, {
      bytes: pngBytes(0, 0),
      format: "png",
      width: 90,
      height: 70,
    });
    expect(hinted).toMatchObject({ ok: true, image: { width: 90, height: 70 } });
    const trusted = await prepare(kept.codec, {
      bytes: pngBytes(300, 200),
      format: "png",
      width: 90,
      height: 70,
    });
    expect(trusted).toMatchObject({ ok: true, image: { width: 300, height: 200 } });

    const converted = fakeCodec({ encodedSizes: [WIRE_IMAGE_MAX_BYTES] });
    const avifResult = await prepare(converted.codec, {
      bytes: avifBytes(4000, 2000),
      format: "avif",
    });
    expect(converted.draw).toHaveBeenCalledWith(1600, 800);
    expect(converted.encode).toHaveBeenCalledWith({ width: 1600, height: 800 }, "image/jpeg", 0.85);
    expect(avifResult).toMatchObject({
      ok: true,
      image: { mimeType: "image/jpeg", width: 1600, height: 800, byteLength: WIRE_IMAGE_MAX_BYTES },
    });
    expect(converted.close).toHaveBeenCalledTimes(1);
    expect(converted.release).toHaveBeenCalledWith({ width: 1600, height: 800 });

    const resized = fakeCodec({ decoded: { width: 3200, height: 3200 } });
    await prepare(resized.codec, { bytes: pngBytes(4000, 2000), format: "png" });
    expect(resized.draw).toHaveBeenCalledWith(1600, 1600);
  });

  it("retries an oversized result as JPEG once and refuses what cannot be decoded or bounded", async () => {
    const over = WIRE_IMAGE_MAX_BYTES + 1;
    const png = pngBytes(4000, 2000);
    const retried = fakeCodec({ encodedSizes: [over, WIRE_IMAGE_MAX_BYTES] });
    const retriedResult = await prepare(retried.codec, { bytes: png, format: "png" });
    expect(retried.encode.mock.calls.map(([, mimeType, quality]) => [mimeType, quality])).toEqual([
      ["image/png", 0.85],
      ["image/jpeg", 0.7],
    ]);
    expect(retriedResult).toMatchObject({
      ok: true,
      image: { mimeType: "image/jpeg", byteLength: WIRE_IMAGE_MAX_BYTES },
    });

    const tooLarge = fakeCodec({ encodedSizes: [over, over] });
    const lying = fakeCodec({ decoded: { width: 9000, height: 9000 } });
    const broken = fakeCodec({ decodeError: new Error("bad") });
    expect([
      await prepare(tooLarge.codec, { bytes: png, format: "png" }),
      await prepare(broken.codec, { bytes: png, format: "png" }),
      await prepare(lying.codec, { bytes: png, format: "png" }),
      await prepare(fakeCodec().codec, { bytes: pngBytes(0, 0), format: "png" }),
      await prepare(fakeCodec().codec, { bytes: png, format: "jpeg" }),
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
      {
        ok: false,
        code: "image-unsupported-format",
        message: "The image bytes do not match the stated format.",
      },
    ]);
    expect(lying.close).toHaveBeenCalledTimes(1);
    expect(lying.draw).not.toHaveBeenCalled();
    expect(tooLarge.close).toHaveBeenCalledTimes(1);
  });

  it("stops on abort at every stage and always closes the decoded image", async () => {
    const png = pngBytes(4000, 2000);
    const before = new AbortController();
    before.abort();
    const untouched = fakeCodec();
    await expect(
      prepare(untouched.codec, { bytes: png, format: "png" }, before.signal),
    ).rejects.toThrow();
    expect(untouched.decode).not.toHaveBeenCalled();

    const afterDecode = new AbortController();
    const decoding = fakeCodec({ onDecode: () => afterDecode.abort() });
    await expect(
      prepare(decoding.codec, { bytes: png, format: "png" }, afterDecode.signal),
    ).rejects.toThrow();
    expect(decoding.draw).not.toHaveBeenCalled();
    expect(decoding.close).toHaveBeenCalledTimes(1);

    const afterDraw = new AbortController();
    const drawing = fakeCodec({ onDraw: () => afterDraw.abort() });
    await expect(
      prepare(drawing.codec, { bytes: png, format: "png" }, afterDraw.signal),
    ).rejects.toThrow();
    expect(drawing.encode).not.toHaveBeenCalled();
    expect(drawing.close).toHaveBeenCalledTimes(1);
    expect(drawing.release).toHaveBeenCalledTimes(1);
  });
});
