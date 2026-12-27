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
 * Renders and prepares flagged pages until `perCall` are ready or the pages run out, within the
 * room the queue has left; each round renders the pages still missing in parallel, so a failed
 * page does not take a slot from a later one. The ready pages are queued in page order. A page
 * already in view is not rendered again and counts as delivered; `failed` marks a page that was
 * tried and not delivered, because the render failed or the queue refused it.
 */
export async function deliverPages(
  deps: PageDeliveryDeps,
  source: PdfPageSource,
  pages: ReadonlyArray<FlaggedPage>,
): Promise<Array<{ page: number; delivered: boolean; failed: boolean }>> {
  const delivered = new Set<number>();
  const tried = new Set<number>();
  const fresh: FlaggedPage[] = [];
  for (const entry of pages) {
    if (deps.queue.view(entry.handle)) delivered.add(entry.page);
    else fresh.push(entry);
  }
  const room = Math.max(0, Math.min(deps.perCall, deps.queue.remaining));
  const ready: Array<{ entry: FlaggedPage; picture: QueuedPicture }> = [];
  let next = 0;
  while (ready.length < room && next < fresh.length && !deps.signal?.aborted) {
    const round = fresh.slice(next, next + room - ready.length);
    next += round.length;
    const rendered = await Promise.all(
      round.map(async (entry) => ({ entry, picture: await pictureOf(deps, source, entry) })),
    );
    for (const { entry, picture } of rendered) {
      tried.add(entry.page);
      if (picture) ready.push({ entry, picture });
    }
  }
  ready.sort((left, right) => left.entry.page - right.entry.page);
  const { accepted } = deps.queue.enqueue(ready.map(({ picture }) => picture));
  for (const { entry } of ready.slice(0, accepted)) delivered.add(entry.page);
  return pages.map(({ page }) => ({
    page,
    delivered: delivered.has(page),
    failed: tried.has(page) && !delivered.has(page),
  }));
}
