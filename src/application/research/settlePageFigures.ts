import type {
  ChatImageOwner,
  ChatImageStore,
  FigureRegistry,
  PageRenderer,
} from "@application/ports";
import { WIRE_IMAGE_MAX_EDGE } from "@core/media";
import { collectFigureRequests, MAX_ANSWER_FIGURES } from "@core/research/deepResearch";

export interface SettlePageFiguresDeps {
  registry: FigureRegistry;
  renderer: PageRenderer;
  store: ChatImageStore;
  owner: ChatImageOwner;
  signal?: AbortSignal;
  newId?: () => string;
}

function freshId(): string {
  return `p${crypto.randomUUID().replaceAll("-", "")}`;
}

async function storePage(
  deps: SettlePageFiguresDeps,
  target: NonNullable<ReturnType<FigureRegistry["pageRenderCandidate"]>>,
): Promise<string | undefined> {
  try {
    const rendered = await deps.renderer.render(target.source, target.page, {
      maxEdge: WIRE_IMAGE_MAX_EDGE,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    if (!rendered.ok || deps.signal?.aborted) return undefined;
    const id = (deps.newId ?? freshId)();
    const mimeType = rendered.format === "png" ? "image/png" : "image/jpeg";
    return (await deps.store.save(deps.owner, id, rendered.bytes, mimeType)) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Stores the pages of web PDFs that an answer places, so a saved chat shows them without a
 * download. Only the first pages that a figure fence names are rendered, at most as many as an
 * answer may place, each once whatever the number of fences, and a page that cannot be stored stays
 * unsettled, so its fence leaves nothing. It gives up after as many failed pages as it may place.
 */
export async function settlePageFigures(
  markdown: string,
  deps: SettlePageFiguresDeps,
): Promise<void> {
  const failed = new Set<string>();
  let placed = 0;
  for (const request of collectFigureRequests(markdown)) {
    if (placed >= MAX_ANSWER_FIGURES || failed.size >= MAX_ANSWER_FIGURES) return;
    if (deps.signal?.aborted) return;
    if (deps.registry.figure(request)) {
      placed += 1;
      continue;
    }
    const target = deps.registry.pageRenderCandidate(request.imageId);
    if (!target || failed.has(request.imageId)) continue;
    const id = await storePage(deps, target);
    if (!id) {
      failed.add(request.imageId);
      continue;
    }
    deps.registry.settle(request.imageId, id);
    placed += 1;
  }
}
