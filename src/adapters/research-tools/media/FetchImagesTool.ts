import { FETCH_IMAGES_TOOL, ToolParseResult, toolFailure } from "@core/agent";
import {
  cleanDescription,
  MAX_PICTURE_QUESTION_CHARS,
  MAX_PICTURES_PER_CALL,
  validateImageUrl,
  type ImageCandidate,
} from "@core/media";
import type { PictureServices } from "@application/ports";
import type { ImageDeliveryQueue, QueuedPicture } from "@application/research";
import { describeUnsafeWebUrl, validatePublicWebUrl } from "@application/sources";
import { defineTool, str, strArray } from "@application/sources/tools";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

const MAX_HANDLE_CHARS = 64;
const MAX_URL_CHARS = 2_048;
const NO_PICTURES_LEFT = "This run has no pictures left to view.";

export interface FetchImagesDeps {
  artifacts: AnswerArtifactRegistry;
  pictures: PictureServices & { queue: ImageDeliveryQueue };
  addresses: boolean;
}

interface FetchImagesInput {
  imageIds: string[];
  urls: string[];
  question?: string;
}

interface PictureFailure {
  imageId?: string;
  url?: string;
  code: string;
  message: string;
  retryable: boolean;
}

export interface FetchImagesOutput {
  delivered: Array<{ imageId: string; width: number; height: number }>;
  failed: PictureFailure[];
  note: string;
}

type Subject = { imageId: string; url?: undefined } | { url: string; imageId?: undefined };

type Step<T> = { ok: true; value: T } | { ok: false; failure: PictureFailure };

function refused(subject: Subject, code: string, message: string, retryable = false) {
  return { ok: false as const, failure: { ...subject, code, message, retryable } };
}

function readItems(value: unknown, maxLength: number): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const entry of value) {
    const item = typeof entry === "string" ? entry.trim() : "";
    if (!item || item.length > maxLength) return undefined;
    if (!items.includes(item)) items.push(item);
  }
  return items;
}

function parseFetchImages(input: Record<string, unknown>): ToolParseResult<FetchImagesInput> {
  const keys = Object.keys(input);
  if (keys.some((key) => key !== "imageIds" && key !== "urls" && key !== "question")) {
    return toolFailure(
      "unknown-property",
      `${FETCH_IMAGES_TOOL} accepts imageIds, urls and question.`,
    );
  }
  const imageIds = readItems(input.imageIds, MAX_HANDLE_CHARS);
  const urls = readItems(input.urls, MAX_URL_CHARS);
  const asked = input.question === undefined ? "" : input.question;
  const question = typeof asked === "string" ? asked.trim() : undefined;
  if (
    !imageIds ||
    !urls ||
    question === undefined ||
    question.length > MAX_PICTURE_QUESTION_CHARS
  ) {
    return toolFailure(
      "invalid-input",
      "imageIds and urls are lists of strings and question is a short text.",
    );
  }
  const total = imageIds.length + urls.length;
  if (total === 0) return toolFailure("no-images", "Pass at least one imageId or url.");
  if (total > MAX_PICTURES_PER_CALL) {
    return toolFailure(
      "too-many-images",
      `One call views at most ${MAX_PICTURES_PER_CALL} images in all; ask for the rest in a later call.`,
    );
  }
  return {
    ok: true,
    value: { imageIds, urls, ...(question ? { question } : {}) },
  };
}

function knownCandidate(artifacts: AnswerArtifactRegistry, subject: Subject): Step<ImageCandidate> {
  const candidate = artifacts.resolve(subject.imageId!);
  return candidate
    ? { ok: true, value: candidate }
    : refused(
        subject,
        "unknown-image-id",
        `${subject.imageId} is not an image handle of this run; use an imageId from a tool result.`,
      );
}

function addressCandidate(subject: Subject, allowed: boolean): Step<ImageCandidate> {
  if (!allowed) {
    return refused(
      subject,
      "image-url-not-allowed",
      "Images by address are not available in this search mode; use an imageId.",
    );
  }
  const checked = validatePublicWebUrl(subject.url!);
  if (!checked.ok) {
    return refused(subject, "image-url-not-allowed", describeUnsafeWebUrl(checked.reason));
  }
  const image = validateImageUrl(checked.url);
  if (!image.ok) {
    return refused(
      subject,
      "image-url-not-allowed",
      `The image address is not allowed (${image.reason}).`,
    );
  }
  return {
    ok: true,
    value: {
      id: `url:${image.url}`,
      origin: "page",
      fullUrl: image.url,
      alt: "",
      sourceUrl: image.url,
      sourceLabel: new URL(image.url).hostname,
    },
  };
}

async function prepare(
  deps: FetchImagesDeps,
  subject: Subject,
  candidate: ImageCandidate,
  signal: AbortSignal | undefined,
): Promise<Step<{ handle: string; picture: QueuedPicture }>> {
  const { loader, normalizer } = deps.pictures;
  try {
    const loaded = await loader.load(candidate, { signal });
    if (!loaded.ok) return refused(subject, loaded.code, loaded.message, loaded.retryable);
    const prepared = await normalizer.prepare(loaded, { signal });
    if (!prepared.ok) return refused(subject, prepared.code, prepared.message);
    const handle = subject.imageId ?? deps.artifacts.register([candidate])[0]?.handle;
    if (!handle) {
      return refused(
        subject,
        "picture-limit",
        "Too many images are in use in this answer to register another.",
      );
    }
    const { mimeType, base64, width, height } = prepared.image;
    return {
      ok: true,
      value: {
        handle,
        picture: {
          part: { handle, mimeType, base64, width, height },
          description: cleanDescription(candidate.description ?? candidate.alt) ?? "",
        },
      },
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return refused(subject, "image-download-failed", "The image could not be loaded.", true);
  }
}

export const FetchImagesTool = defineTool<FetchImagesDeps, FetchImagesInput, FetchImagesOutput>({
  name: FETCH_IMAGES_TOOL,
  description: `Look at images. Pass up to ${MAX_PICTURES_PER_CALL} items in all: \`imageIds\` from tool results, or \`urls\` of public https images. The pictures arrive as a message in the next round, not in this result, and each counts against a limit for the run. Look at a picture before describing it or choosing a crop.`,
  schema: {
    imageIds: strArray(MAX_PICTURES_PER_CALL, MAX_HANDLE_CHARS, {
      description: "Image handles listed by earlier tool results.",
    }),
    urls: strArray(MAX_PICTURES_PER_CALL, MAX_URL_CHARS, {
      description: "Public https addresses of images, when no handle exists.",
    }),
    question: str(MAX_PICTURE_QUESTION_CHARS, {
      description: "What to look for in the pictures, in a short sentence.",
    }),
  },
  parse: (input) => parseFetchImages(input),
  execute: async (deps, input, context) => {
    const { signal } = context;
    const { queue } = deps.pictures;
    const subjects: Subject[] = [
      ...input.imageIds.map((imageId) => ({ imageId })),
      ...input.urls.map((url) => ({ url })),
    ];
    const ready: Array<{ subject: Subject; handle: string; picture: QueuedPicture }> = [];
    const inView: FetchImagesOutput["delivered"] = [];
    const failed: PictureFailure[] = [];
    for (const subject of subjects) {
      if (signal?.aborted)
        return toolFailure("fetch-images-cancelled", "Viewing images was cancelled.");
      const candidate = subject.imageId
        ? knownCandidate(deps.artifacts, subject)
        : addressCandidate(subject, deps.addresses);
      if (!candidate.ok) {
        failed.push(candidate.failure);
        continue;
      }
      const known = subject.imageId ?? deps.artifacts.handleFor(candidate.value.id);
      const size = known ? queue.view(known) : undefined;
      if (known && ready.some((entry) => entry.handle === known)) continue;
      if (known && size) {
        if (!inView.some((item) => item.imageId === known))
          inView.push({ imageId: known, ...size });
        continue;
      }
      if (ready.length >= queue.remaining) {
        failed.push(refused(subject, "picture-limit", NO_PICTURES_LEFT).failure);
        continue;
      }
      try {
        const outcome = await prepare(deps, subject, candidate.value, signal);
        if (!outcome.ok) failed.push(outcome.failure);
        else if (!ready.some((entry) => entry.handle === outcome.value.handle)) {
          ready.push({ subject, ...outcome.value });
        }
      } catch {
        return toolFailure("fetch-images-cancelled", "Viewing images was cancelled.");
      }
    }
    const { accepted } = queue.enqueue(
      ready.map((entry) => entry.picture),
      input.question,
    );
    for (const entry of ready.slice(accepted)) {
      failed.push(refused(entry.subject, "picture-limit", NO_PICTURES_LEFT).failure);
    }
    const fresh = ready.slice(0, accepted).map(({ handle, picture }) => {
      deps.artifacts.pin(handle);
      return { imageId: handle, width: picture.part.width, height: picture.part.height };
    });
    return {
      ok: true,
      value: {
        delivered: [...inView, ...fresh],
        failed,
        note: deliveryNote(fresh.length, inView.length),
      },
    };
  },
});

function deliveryNote(fresh: number, inView: number): string {
  if (fresh === 0 && inView === 0) return "No picture was delivered.";
  const already = inView > 0 ? " The pictures already in view are not sent again." : "";
  return fresh > 0
    ? `The pictures arrive in the next message.${already}`
    : "The pictures are already in view.";
}
