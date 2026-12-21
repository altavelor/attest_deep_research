import {
  ARTIFACT_LIMITS,
  artifactMarker,
  clampText,
  isImageCrop,
  type AnswerArtifact,
  type AnswerImage,
  type ImageCrop,
} from "@core/media";
import { MAX_REPORT_BLOCK_CHARS, stripReportFences, type ReportFenceReader } from "./reportFences";

export const ANSWER_FIGURE_FENCE = "attest-figure";
export const MAX_ANSWER_FIGURES = 6;

const MAX_HANDLE_CHARS = 64;
const FIGURE_KEYS: readonly string[] = ["imageId", "crop", "caption"];

export interface FigureRequest {
  imageId: string;
  crop?: ImageCrop;
  caption?: string;
}

export type FigureResolver = (request: FigureRequest) => AnswerImage | undefined;

export interface FigureState {
  nextId(): string;
  accepted: number;
  push(artifact: AnswerArtifact): void;
}

/**
 * Reads the body of a figure fence: an image handle, an optional crop as four fractions and an
 * optional caption. An invalid crop is dropped and the whole image stays; anything else
 * malformed rejects the fence.
 */
export function readFigureRequest(body: string): FigureRequest | undefined {
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  const entries = content as Record<string, unknown>;
  if (!Object.keys(entries).every((key) => FIGURE_KEYS.includes(key))) return undefined;
  const { imageId, crop, caption } = entries;
  if (typeof imageId !== "string" || imageId.length === 0 || imageId.length > MAX_HANDLE_CHARS) {
    return undefined;
  }
  if (caption !== undefined && typeof caption !== "string") return undefined;
  const text = clampText(caption, ARTIFACT_LIMITS.captionLength);
  const region = cropOf(crop);
  return {
    imageId,
    ...(region ? { crop: region } : {}),
    ...(text ? { caption: text } : {}),
  };
}

function cropOf(value: unknown): ImageCrop | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  const [x, y, width, height] = value as unknown[];
  const crop = { x, y, width, height };
  return isImageCrop(crop) ? crop : undefined;
}

/**
 * Turns a figure fence into a one-image gallery and leaves its marker where the fence stood. A
 * fence whose image cannot be resolved, or that comes after the figure cap, leaves nothing.
 */
export function figureReader(resolve: FigureResolver, state: FigureState): ReportFenceReader {
  return {
    read(body) {
      const request = body === undefined ? undefined : readFigureRequest(body);
      const image = request && state.accepted < MAX_ANSWER_FIGURES ? resolve(request) : undefined;
      if (!image) return undefined;
      state.accepted += 1;
      const id = state.nextId();
      state.push({ type: "image-gallery", id, images: [{ ...image, id }] });
      return `\n${artifactMarker(id)}\n\n`;
    },
  };
}

export const MAX_FIGURE_REQUESTS = 100;

/**
 * Lists the figure requests an answer text holds, in order, by the same fences and bounds that
 * `extractAnswerBlocks` reads, without changing the text. A fence that is unclosed, too long or
 * malformed is skipped, and the list stops at `MAX_FIGURE_REQUESTS`.
 */
export function collectFigureRequests(markdown: string): FigureRequest[] {
  const found: FigureRequest[] = [];
  const reader: ReportFenceReader = {
    maxBodyChars: MAX_REPORT_BLOCK_CHARS,
    read(body) {
      const request = body === undefined ? undefined : readFigureRequest(body);
      if (request && found.length < MAX_FIGURE_REQUESTS) found.push(request);
    },
  };
  stripReportFences(markdown, new Map([[ANSWER_FIGURE_FENCE, reader]]));
  return found;
}
