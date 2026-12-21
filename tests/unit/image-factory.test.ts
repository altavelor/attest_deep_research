import { vi } from "vitest";

import { createImageDownloader } from "@apps/obsidian/composition/imageFactory";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { pngBytes } from "../support/imageBytes";
import { settle } from "../support/async";

const transport = vi.hoisted(() => vi.fn());

vi.mock("@apps/obsidian/obsidianFetch", () => ({ obsidianRequestFetch: transport }));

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
