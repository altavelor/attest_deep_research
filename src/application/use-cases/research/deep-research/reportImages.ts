import type { ImageSearchRegistry, ImageSearchSource } from "@application/ports";
import {
  ARTIFACT_LIMITS,
  clampText,
  imageQueryVariants,
  isAnswerImage,
  rankImageCandidates,
  sharesQueryTerm,
  toAnswerImage,
  validateImageUrl,
  validatePublicHttpsUrl,
  type AnswerImage,
  type ImageCandidate,
  type ImageGalleryArtifact,
  type ImageUrlCheck,
} from "@core/media";
import {
  MAX_REPORT_IMAGE_QUERIES,
  MAX_REPORT_IMAGES,
  type ReportImageRequest,
} from "@core/research/deepResearch";
import { redactSensitiveText, scheduleTimeout } from "@shared";

export const REPORT_IMAGE_TIMEOUT_MS = 20_000;

interface ImageLookup {
  query: string;
  responses: ImageCandidate[][];
}

/** Finds a bounded gallery, keeping completed source responses if the deadline elapses. */
export async function findReportImages(
  registry: ImageSearchRegistry,
  requests: readonly ReportImageRequest[],
  signal?: AbortSignal,
): Promise<ImageGalleryArtifact | null> {
  if (signal?.aborted || requests.length === 0) return null;
  const sources = registry.enabledImageSources();
  if (sources.length === 0) return null;
  const selected = requests.slice(0, MAX_REPORT_IMAGE_QUERIES);
  const lookups: ImageLookup[] = selected.map(({ query }) => ({
    query: redactSensitiveText(query),
    responses: [],
  }));

  const search = new AbortController();
  let release!: () => void;
  const ended = new Promise<void>((resolve) => (release = resolve));
  const stop = () => {
    search.abort(signal?.reason);
    release();
  };
  signal?.addEventListener("abort", stop, { once: true });
  const deadline = scheduleTimeout(stop, REPORT_IMAGE_TIMEOUT_MS);
  try {
    await Promise.race([
      ended,
      Promise.all(lookups.map((lookup) => searchVariants(sources, lookup, search.signal))),
    ]);
    if (signal?.aborted) return null;

    const images = selectGalleryImages(lookups);
    if (images.length === 0) return null;
    const title = selected
      .find((request) => request.title?.trim())
      ?.title?.trim()
      .slice(0, ARTIFACT_LIMITS.titleLength);
    return { type: "image-gallery", id: "report-gallery-1", ...(title ? { title } : {}), images };
  } finally {
    deadline.cancel();
    signal?.removeEventListener("abort", stop);
  }
}

async function searchVariants(
  sources: readonly ImageSearchSource[],
  lookup: ImageLookup,
  signal: AbortSignal,
): Promise<void> {
  for (const variant of imageQueryVariants(lookup.query)) {
    if (signal.aborted) return;
    await Promise.all(
      sources.map(async (source, index) => {
        if (signal.aborted) return;
        try {
          const limit = ARTIFACT_LIMITS.galleryImages;
          const results = await source.searchImages(variant, { limit, signal });
          if (!signal.aborted && Array.isArray(results)) {
            lookup.responses[index] = results.slice(0, limit);
          }
        } catch {
          return;
        }
      }),
    );
    if (lookup.responses.some((response) => response.length > 0)) return;
  }
}

function selectGalleryImages(lookups: readonly ImageLookup[]): AnswerImage[] {
  const queues = lookups.map(({ query, responses }) => {
    const candidates = responses.flat().flatMap((candidate) => {
      const safe = safeReportCandidate(candidate);
      return safe && sharesQueryTerm(safe, query) ? [safe] : [];
    });
    return rankImageCandidates(candidates, query, ARTIFACT_LIMITS.galleryImages);
  });
  const images: AnswerImage[] = [];
  const seen = new Set<string>();
  while (images.length < MAX_REPORT_IMAGES && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const id = `report-image-${images.length + 1}`;
      while (queue.length > 0) {
        const candidate = queue.shift()!;
        const urls = [candidate.fullUrl, candidate.thumbnailUrl].filter(
          (url): url is string => url !== undefined,
        );
        if (urls.some((url) => seen.has(url))) continue;
        const image = toAnswerImage({ ...candidate, id });
        if (image && candidate.licenceUrl) image.licenceUrl = candidate.licenceUrl;
        if (!isAnswerImage(image)) continue;
        for (const url of urls) seen.add(url);
        images.push(image);
        break;
      }
      if (images.length === MAX_REPORT_IMAGES) return images;
    }
  }
  return images;
}

/** Validates external locations before ranking and limits text used for matching and attribution. */
function safeReportCandidate(candidate: ImageCandidate): ImageCandidate | undefined {
  const sourceUrl = boundedUrl(candidate?.sourceUrl, validatePublicHttpsUrl);
  const fullUrl = boundedUrl(candidate?.fullUrl, validateImageUrl);
  const thumbnailUrl = boundedUrl(candidate?.thumbnailUrl, validateImageUrl);
  const location = fullUrl ?? thumbnailUrl;
  if (!sourceUrl || !location) return undefined;

  return {
    id: location,
    origin: "provider",
    fullUrl,
    thumbnailUrl,
    alt: boundedText(candidate.alt, ARTIFACT_LIMITS.altLength) ?? "",
    caption: boundedText(candidate.caption, ARTIFACT_LIMITS.captionLength),
    sourceUrl,
    sourceLabel:
      boundedText(candidate.sourceLabel, ARTIFACT_LIMITS.titleLength) ??
      new URL(sourceUrl).hostname,
    licensed: candidate.licensed === true,
    licenceName: boundedText(candidate.licenceName, ARTIFACT_LIMITS.labelLength),
    licenceUrl:
      candidate.licensed === true
        ? boundedUrl(candidate.licenceUrl, validatePublicHttpsUrl)
        : undefined,
    width: Number.isFinite(candidate.width) ? candidate.width : undefined,
    height: Number.isFinite(candidate.height) ? candidate.height : undefined,
  };
}

function boundedUrl(value: unknown, check: (url: string) => ImageUrlCheck): string | undefined {
  if (typeof value !== "string" || value.length > ARTIFACT_LIMITS.urlLength) return undefined;
  const result = check(value);
  return result.ok && result.url.length <= ARTIFACT_LIMITS.urlLength ? result.url : undefined;
}

function boundedText(value: unknown, limit: number): string | undefined {
  return typeof value === "string" ? clampText(value.slice(0, limit + 1), limit) : undefined;
}
