const ascii = (text: string): number[] => [...text].map((character) => character.charCodeAt(0));
const u32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];

/** A PNG header that declares the size, padded with zero bytes to the requested length. */
export function pngBytes(width: number, height: number, length = 24): Uint8Array<ArrayBuffer> {
  const header = [0x89, ...ascii("PNG\r\n\x1a\n"), ...u32(13), ...ascii("IHDR")];
  const bytes = new Uint8Array(Math.max(length, 24));
  bytes.set([...header, ...u32(width), ...u32(height)]);
  return bytes;
}

/** A JPEG that holds only a frame header with the declared size, padded to the requested length. */
export function jpegBytes(width: number, height: number, length = 0): Uint8Array<ArrayBuffer> {
  const frame = [0xff, 0xc0, 0, 11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1];
  const bytes = new Uint8Array(Math.max(length, frame.length + 6));
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0, 2, ...frame]);
  return bytes;
}

/** A GIF header that declares the size. */
export function gifBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    ...ascii("GIF89a"),
    width & 0xff,
    width >> 8,
    height & 0xff,
    height >> 8,
  ]);
}

function box(type: string, payload: number[]): number[] {
  return [...u32(8 + payload.length), ...ascii(type), ...payload];
}

/** An AVIF file reduced to its brand box and the box chain that holds the size. */
export function avifBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const ispe = box("ispe", [0, 0, 0, 0, ...u32(width), ...u32(height)]);
  const meta = box("meta", [0, 0, 0, 0, ...box("iprp", box("ipco", ispe))]);
  return Uint8Array.from([
    ...box("ftyp", [...ascii("mif1"), 0, 0, 0, 0, ...ascii("avif")]),
    ...meta,
  ]);
}

/** A lossless WebP header that declares the size. */
export function webpBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bits = (width - 1) | ((height - 1) << 14);
  return Uint8Array.from([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBPVP8L"),
    0,
    0,
    0,
    0,
    0x2f,
    bits & 0xff,
    (bits >> 8) & 0xff,
    (bits >> 16) & 0xff,
    (bits >> 24) & 0xff,
  ]);
}

/** A lossy WebP header whose raw 16-bit width field is set, so the 14-bit size can come out as zero. */
export function webpLossyBytes(rawWidth: number, rawHeight: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBPVP8 "),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    rawWidth & 0xff,
    rawWidth >> 8,
    rawHeight & 0xff,
    rawHeight >> 8,
  ]);
}

/** A file-type box with the given brands, padded with zero bytes after the compatible brands to the requested size. */
export function ftypBytes(
  major: string,
  minorVersion: number,
  compatible: string[],
  size = 16 + compatible.length * 4,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set([
    ...u32(size),
    ...ascii("ftyp"),
    ...ascii(major),
    ...u32(minorVersion),
    ...compatible.flatMap(ascii),
  ]);
  return bytes;
}
