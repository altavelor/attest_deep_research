const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_STORED_BLOCK = 0xffff;
const CRC_TABLE = buildCrcTable();

/**
 * Encodes 8-bit RGB pixels as a PNG whose zlib stream uses stored deflate
 * blocks, so it needs no compressor and runs wherever core runs. Rows are
 * `width * 3` bytes, top to bottom.
 */
export function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const rowBytes = width * 3;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError("PNG dimensions must be positive integers.");
  }
  if (rgb.length !== rowBytes * height) {
    throw new RangeError("PNG pixel data does not match its dimensions.");
  }
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw.set(rgb.subarray(row * rowBytes, (row + 1) * rowBytes), row * (rowBytes + 1) + 1);
  }
  const header = new Uint8Array(13);
  writeUint32(header, 0, width);
  writeUint32(header, 4, height);
  header[8] = 8;
  header[9] = 2;
  return concat([
    Uint8Array.from(PNG_SIGNATURE),
    chunk("IHDR", header),
    chunk("IDAT", zlibStored(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

function zlibStored(data: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(data.length / MAX_STORED_BLOCK));
  const output = new Uint8Array(2 + data.length + blocks * 5 + 4);
  output[0] = 0x78;
  output[1] = 0x01;
  let offset = 2;
  for (let block = 0; block < blocks; block += 1) {
    const start = block * MAX_STORED_BLOCK;
    const part = data.subarray(start, Math.min(data.length, start + MAX_STORED_BLOCK));
    output[offset] = block === blocks - 1 ? 1 : 0;
    output[offset + 1] = part.length & 0xff;
    output[offset + 2] = part.length >>> 8;
    output[offset + 3] = ~part.length & 0xff;
    output[offset + 4] = (~part.length >>> 8) & 0xff;
    output.set(part, offset + 5);
    offset += 5 + part.length;
  }
  writeUint32(output, offset, adler32(data));
  return output;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + data.length);
  for (let index = 0; index < 4; index += 1) body[index] = type.charCodeAt(index);
  body.set(data, 4);
  const output = new Uint8Array(8 + data.length + 4);
  writeUint32(output, 0, data.length);
  output.set(body, 4);
  writeUint32(output, 4 + body.length, crc32(body));
  return output;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function adler32(data: Uint8Array): number {
  let low = 1;
  let high = 0;
  for (const byte of data) {
    low = (low + byte) % 65521;
    high = (high + low) % 65521;
  }
  return ((high << 16) | low) >>> 0;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
}
