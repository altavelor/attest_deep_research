import { crc32, inflateSync } from "node:zlib";

import { VISION_PROBE_COLORS, checkVisionReply, createVisionProbe } from "@core/media";
import { encodePng } from "@core/media/pngEncode";

interface DecodedPng {
  width: number;
  height: number;
  pixels: Uint8Array;
  crcsValid: boolean;
}

function decodePng(png: Uint8Array): DecodedPng {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let crcsValid = true;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    const body = png.subarray(offset + 8, offset + 8 + length);
    const stored = view.getUint32(offset + 8 + length);
    crcsValid &&= stored === crc32(png.subarray(offset + 4, offset + 8 + length));
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
    }
    if (type === "IDAT") idat.push(Buffer.from(body));
    offset += 12 + length;
  }
  const raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  const pixels = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row += 1) {
    pixels.set(
      raw.subarray(row * (width * 3 + 1) + 1, (row + 1) * (width * 3 + 1)),
      row * width * 3,
    );
  }
  return { width, height, pixels, crcsValid };
}

function pixelAt(image: DecodedPng, x: number, y: number): number[] {
  const index = (y * image.width + x) * 3;
  return [...image.pixels.subarray(index, index + 3)];
}

describe("vision probe image", () => {
  it("draws the expected colours in the four quadrants of a valid 64x64 PNG", () => {
    const draws = [0, 0.2, 0.5, 0.99];
    const probe = createVisionProbe(() => draws.shift() ?? 0);
    const image = decodePng(probe.png);
    expect([...probe.png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect([image.width, image.height, image.crcsValid]).toEqual([64, 64, true]);
    expect(probe.expected).toEqual(["red", "green", "orange", "white"]);
    const named = (name: string) => [...VISION_PROBE_COLORS.find((c) => c.name === name)!.rgb];
    expect([pixelAt(image, 16, 16), pixelAt(image, 48, 16)]).toEqual([
      named("red"),
      named("green"),
    ]);
    expect([pixelAt(image, 16, 48), pixelAt(image, 48, 48)]).toEqual([
      named("orange"),
      named("white"),
    ]);
    for (const name of probe.expected) expect(probe.prompt).toContain(name);
  });

  it("splits large pictures into several stored blocks and rejects mismatched pixel data", () => {
    const rgb = new Uint8Array(150 * 150 * 3).fill(7);
    const image = decodePng(encodePng(150, 150, rgb));
    expect([image.width, image.height, image.crcsValid]).toEqual([150, 150, true]);
    expect(Buffer.from(image.pixels).equals(Buffer.from(rgb))).toBe(true);
    expect(() => encodePng(2, 2, new Uint8Array(3))).toThrow(RangeError);
    expect(() => encodePng(0, 2, new Uint8Array(0))).toThrow(RangeError);
  });
});

describe("checkVisionReply", () => {
  it("accepts the colours in order and rejects a wrong order, a missing colour and extras", () => {
    const expected = ["red", "green", "red", "white"];
    expect(checkVisionReply("Red, GREEN, red and White.", expected)).toBe(true);
    expect(checkVisionReply("green, red, red, white", expected)).toBe(false);
    expect(checkVisionReply("red, green, red", expected)).toBe(false);
    expect(checkVisionReply("red, green, red, white, blue", expected)).toBe(false);
  });
});
