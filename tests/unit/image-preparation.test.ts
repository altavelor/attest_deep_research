import {
  planImagePreparation,
  sniffImageFormat,
  WIRE_IMAGE_MAX_BYTES,
  WIRE_IMAGE_MAX_EDGE,
} from "@core/media";
import type { EligibleImageFormat } from "@core/media";
import {
  avifBytes,
  ftypBytes,
  gifBytes,
  jpegBytes,
  pngBytes,
  webpBytes,
} from "../support/imageBytes";

describe("sniffImageFormat", () => {
  it("names a container only from its signature", () => {
    expect(sniffImageFormat(pngBytes(8, 8))).toBe("png");
    expect(sniffImageFormat(jpegBytes(8, 8))).toBe("jpeg");
    expect(sniffImageFormat(gifBytes(8, 8))).toBe("gif");
    expect(sniffImageFormat(webpBytes(8, 8))).toBe("webp");
    expect(sniffImageFormat(avifBytes(8, 8))).toBe("avif");
    expect(sniffImageFormat(Uint8Array.from([..."GIF87a"].map((c) => c.charCodeAt(0))))).toBe(
      "gif",
    );
    expect(sniffImageFormat(ftypBytes("avis", 0, []))).toBe("avif");
    expect(sniffImageFormat(ftypBytes("avif", 7, ["mif1"]))).toBe("avif");
    expect(sniffImageFormat(ftypBytes("mif1", 0, ["avif"]))).toBe("avif");
    expect(sniffImageFormat(ftypBytes("mif1", 0x61766966, []))).toBeUndefined();
    expect(
      sniffImageFormat(ftypBytes("mif1", 0, [...Array(12).fill("mif1"), "avif"])),
    ).toBeUndefined();
    expect(
      sniffImageFormat(Uint8Array.from([..."RIFF....WAVEfmt "].map((c) => c.charCodeAt(0)))),
    ).toBeUndefined();
    expect(sniffImageFormat(new TextEncoder().encode("<html><svg/>"))).toBeUndefined();
    expect(sniffImageFormat(new Uint8Array())).toBeUndefined();
  });
});

describe("planImagePreparation", () => {
  const plan = (
    format: EligibleImageFormat,
    width: number,
    height: number,
    byteLength = 1000,
  ): ReturnType<typeof planImagePreparation> =>
    planImagePreparation({ format, width, height, byteLength });

  it("keeps wire formats within the limits, re-encodes the rest and rejects past the pixel limit", () => {
    expect(plan("jpeg", WIRE_IMAGE_MAX_EDGE, 900, WIRE_IMAGE_MAX_BYTES)).toEqual({
      action: "keep",
      mimeType: "image/jpeg",
      width: WIRE_IMAGE_MAX_EDGE,
      height: 900,
    });
    expect(plan("jpeg", WIRE_IMAGE_MAX_EDGE + 1, 900)).toMatchObject({ action: "reencode" });
    expect(plan("webp", 800, 600, WIRE_IMAGE_MAX_BYTES + 1)).toEqual({
      action: "reencode",
      mimeType: "image/jpeg",
      width: 800,
      height: 600,
    });
    expect(plan("gif", 100, 100)).toMatchObject({ action: "reencode", mimeType: "image/png" });
    expect(plan("avif", 100, 100)).toMatchObject({ action: "reencode", mimeType: "image/jpeg" });
    expect(plan("png", 4000, 2000)).toEqual({
      action: "reencode",
      mimeType: "image/png",
      width: WIRE_IMAGE_MAX_EDGE,
      height: 800,
    });
    expect(plan("png", 3200, 1001)).toMatchObject({ width: 1600, height: 501 });
    expect(plan("png", 1001, 3200)).toMatchObject({ width: 501, height: 1600 });
    expect(plan("jpeg", 10000, 3)).toMatchObject({ width: 1600, height: 1 });
    expect(plan("jpeg", 8000, 5000)).toMatchObject({ action: "reencode", width: 1600 });
    expect(plan("jpeg", 8000, 5001)).toEqual({ reject: "image-too-large" });
  });
});
