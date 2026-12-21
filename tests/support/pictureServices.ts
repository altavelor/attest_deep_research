import { vi } from "vitest";

import type { ImageCandidate } from "@core/media";
import type { PictureLoadResult } from "@application/ports";

export const PICTURE_BASE64 = "UElDVFVSRQ==";

/** Picture services whose loader fails the listed candidates and whose normalizer accepts the rest. */
export function fakePictureServices(failing: Record<string, PictureLoadResult> = {}) {
  return {
    loader: {
      load: vi.fn(
        async (candidate: ImageCandidate): Promise<PictureLoadResult> =>
          failing[candidate.id] ?? { ok: true, bytes: new Uint8Array([1]), format: "png" },
      ),
    },
    normalizer: {
      prepare: vi.fn(async () => ({
        ok: true as const,
        image: {
          mimeType: "image/png" as const,
          base64: PICTURE_BASE64,
          width: 40,
          height: 30,
          byteLength: 3,
        },
      })),
    },
    downloader: { download: vi.fn() },
  };
}
