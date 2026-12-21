import type { FigureRegistry, PictureServices } from "@application/ports";
import { ImageDeliveryQueue, settlePageFigures } from "@application/research";
import { pictureLimitFor } from "@core/media";
import type { FigureResolver } from "@core/research/deepResearch";
import type { ResearchPreset } from "@core/research/deepResearch";
import type { ResearchStrategyDeps } from "./ResearchStrategy";

export const NO_PICTURES_IN_VIEW =
  "No picture is in view in this request: write no crop for any figure; an image is placed whole.";

export interface RunPictures {
  queue: ImageDeliveryQueue;
  images: PictureServices & { queue: ImageDeliveryQueue };
}

/** Builds the picture queue of one run at its work level, or nothing when the model cannot see. */
export function createRunPictures(
  level: ResearchPreset,
  services: PictureServices | undefined,
): RunPictures | undefined {
  if (!services) return undefined;
  const queue = new ImageDeliveryQueue(pictureLimitFor(level));
  return { queue, images: { ...services, queue } };
}

/** Resolves figure fences against the registry, dropping a crop the writer made without sight. */
export function figureResolver(registry: FigureRegistry, blind: boolean): FigureResolver {
  return (request) => {
    const { crop: _crop, ...whole } = request;
    return registry.figure(blind ? whole : request);
  };
}

/**
 * Stores the web PDF pages the answer places, when the run has a store for them and a renderer;
 * without either, those figures stay unsettled and leave nothing in the answer.
 */
export async function settleAnswerFigures(
  deps: Pick<ResearchStrategyDeps, "chatImages" | "pageRenderer">,
  registry: FigureRegistry,
  answerText: string,
  signal?: AbortSignal,
): Promise<void> {
  const { chatImages, pageRenderer } = deps;
  if (!chatImages || !pageRenderer) return;
  await settlePageFigures(answerText, {
    registry,
    renderer: pageRenderer,
    store: chatImages.store,
    owner: chatImages.owner,
    ...(signal ? { signal } : {}),
  });
}
