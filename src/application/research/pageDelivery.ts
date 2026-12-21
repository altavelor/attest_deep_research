import type { PageRenderer, ImageNormalizer, PdfPageSource } from "@application/ports";
import type { PageSignReason } from "@core/media";
import type { ImageDeliveryQueue, QueuedPicture } from "./ImageDeliveryQueue";

export interface PageDeliveryDeps {
  renderer: PageRenderer;
  normalizer: ImageNormalizer;
  queue: ImageDeliveryQueue;
  perCall: number;
  signal?: AbortSignal;
}

interface FlaggedPage {
  page: number;
  handle: string;
  reasons: PageSignReason[];
}

async function pictureOf(
  deps: PageDeliveryDeps,
  source: PdfPageSource,
  { page, handle, reasons }: FlaggedPage,
): Promise<QueuedPicture | undefined> {
  try {
    const rendered = await deps.renderer.render(source, page, { signal: deps.signal });
    if (!rendered.ok) return undefined;
    const prepared = await deps.normalizer.prepare(
      {
        bytes: rendered.bytes,
        format: rendered.format,
        width: rendered.width,
        height: rendered.height,
      },
      { signal: deps.signal },
    );
    if (!prepared.ok) return undefined;
    const { mimeType, base64, width, height } = prepared.image;
    return {
      part: { handle, mimeType, base64, width, height },
      description: [`Page ${page}`, ...reasons].join(", "),
    };
  } catch {
    return undefined;
  }
}

/**
 * Renders and prepares the flagged pages the queue has room for, at most `perCall` of them, in
 * parallel, and queues them in page order. A page already in view is not rendered again and counts
 * as delivered; a page that fails or is refused by the queue is reported as not delivered.
 */
export async function deliverPages(
  deps: PageDeliveryDeps,
  source: PdfPageSource,
  pages: ReadonlyArray<FlaggedPage>,
): Promise<Array<{ page: number; delivered: boolean }>> {
  const delivered = new Set<number>();
  const fresh: FlaggedPage[] = [];
  for (const entry of pages) {
    if (deps.queue.view(entry.handle)) delivered.add(entry.page);
    else fresh.push(entry);
  }
  const room = Math.max(0, Math.min(deps.perCall, deps.queue.remaining));
  const rendered = await Promise.all(
    fresh
      .slice(0, room)
      .map(async (entry) => ({ entry, picture: await pictureOf(deps, source, entry) })),
  );
  const ready = rendered.flatMap(({ entry, picture }) => (picture ? [{ entry, picture }] : []));
  const { accepted } = deps.queue.enqueue(ready.map(({ picture }) => picture));
  for (const { entry } of ready.slice(0, accepted)) delivered.add(entry.page);
  return pages.map(({ page }) => ({ page, delivered: delivered.has(page) }));
}
