import { afterEach, vi } from "vitest";

import { createCanvasImageCodec } from "@apps/obsidian/imageCodec";

interface FakeCanvas {
  width: number;
  height: number;
  context: {
    fillStyle: string;
    fillRect: ReturnType<typeof vi.fn>;
    drawImage: ReturnType<typeof vi.fn>;
  };
}

const canvases: FakeCanvas[] = [];

function stubGlobals(blobType?: string) {
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 3000, height: 2000, close })),
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      readonly context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };

      constructor(
        public width: number,
        public height: number,
      ) {
        canvases.push(this);
      }

      getContext() {
        return this.context;
      }

      async convertToBlob(options: { type: string }) {
        return new Blob([new Uint8Array([1, 2, 3])], { type: blobType ?? options.type });
      }
    },
  );
  return close;
}

afterEach(() => {
  vi.unstubAllGlobals();
  canvases.length = 0;
});

describe("createCanvasImageCodec", () => {
  it("closes the bitmap once, whitens only JPEG output, shrinks spent canvases and rejects a wrong blob type", async () => {
    const close = stubGlobals();
    const codec = createCanvasImageCodec();
    const decoded = await codec.decode(new Uint8Array([1]), "image/avif");
    expect([decoded.width, decoded.height]).toEqual([3000, 2000]);

    const drawn = await decoded.draw(1500, 1000);
    decoded.close?.();
    expect(close).toHaveBeenCalledTimes(1);
    expect(canvases[0]).toMatchObject({ width: 1500, height: 1000 });

    expect(await codec.encode(drawn, "image/png", 0.85)).toEqual(new Uint8Array([1, 2, 3]));
    expect(canvases).toHaveLength(1);
    expect(canvases[0]?.context.fillRect).not.toHaveBeenCalled();

    expect(await codec.encode(drawn, "image/jpeg", 0.85)).toEqual(new Uint8Array([1, 2, 3]));
    expect(canvases).toHaveLength(2);
    expect(canvases[1]?.context.fillStyle).toBe("#ffffff");
    expect(canvases[1]?.context.fillRect).toHaveBeenCalledWith(0, 0, 1500, 1000);
    expect(canvases[1]).toMatchObject({ width: 0, height: 0 });
    expect(canvases[0]).toMatchObject({ width: 1500, height: 1000 });

    codec.release?.(drawn);
    expect(canvases[0]).toMatchObject({ width: 0, height: 0 });

    stubGlobals("image/png");
    const other = await createCanvasImageCodec().decode(new Uint8Array([1]), "image/gif");
    const surface = await other.draw(10, 10);
    await expect(createCanvasImageCodec().encode(surface, "image/jpeg", 0.85)).rejects.toThrow(
      "could not encode",
    );
  });
});
