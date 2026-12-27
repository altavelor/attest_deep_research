import type { PictureLoader, VaultWriter } from "@application/ports";
import { defineTool, raw, str } from "@application/sources/tools";
import { SAVE_VAULT_IMAGE_TOOL, toolFailure } from "@core/agent";
import {
  IMAGE_EXTRACTION_LIMITS,
  VAULT_DRAWING_LIMITS,
  imageFormatFromPath,
  isSafeVaultImagePath,
  renderVaultDrawing,
  sniffImageFormat,
  validateImageUrl,
  type ImageCandidate,
} from "@core/media";
import { folderOf } from "../download/documentDownload";
import { NOTE_PERMISSIONS } from "../note/createNoteTools";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

const MAX_PATH_CHARS = 255;
const INVALID_PATH_CHARACTERS = /[<>:"|?*#^[\]]/;
const limits = VAULT_DRAWING_LIMITS;
const number = { type: "number", minimum: 0, maximum: limits.maxEdge };
const edge = { type: "integer", minimum: 1, maximum: limits.maxEdge };
const paint = { type: "string", maxLength: 7, description: "Six-digit hex color or none." };

interface SaveVaultImageInput {
  path: string;
  imageId?: string;
  url?: string;
  drawing?: unknown;
}

export interface SaveVaultImageDeps {
  writer: Pick<VaultWriter, "exists" | "ensureFolder" | "createBinaryFile">;
  artifacts: AnswerArtifactRegistry;
  loader?: PictureLoader;
  web: boolean;
}

function validatePath(path: string): boolean {
  return (
    isSafeVaultImagePath(path) &&
    !INVALID_PATH_CHARACTERS.test(path) &&
    ![...path].some((char) => char.charCodeAt(0) < 32) &&
    path
      .split("/")
      .every((part) => part === part.trim() && !part.startsWith(".") && !part.endsWith("."))
  );
}

async function sourceBytes(
  deps: SaveVaultImageDeps,
  input: SaveVaultImageInput,
  signal: AbortSignal,
) {
  if (input.drawing !== undefined) {
    const svg = renderVaultDrawing(input.drawing);
    if (!svg)
      return toolFailure(
        "invalid-drawing",
        "Use bounded SVG path data and plain text labels for the drawing.",
      );
    if (!/\.svg$/i.test(input.path)) {
      return toolFailure("invalid-path", "A drawing destination must end in .svg.");
    }
    return { ok: true as const, value: new TextEncoder().encode(svg) };
  }

  let image: ImageCandidate | undefined;
  if (input.imageId) {
    image = deps.artifacts.resolve(input.imageId);
    if (!image) return toolFailure("unknown-image-id", "Use an imageId from this run.");
  } else {
    const url = validateImageUrl(input.url ?? "");
    if (!url.ok) return toolFailure("image-url-not-allowed", "Use a public HTTPS image URL.");
    image = {
      id: `url:${url.url}`,
      origin: "page",
      fullUrl: url.url,
      sourceUrl: url.url,
      sourceLabel: url.url,
      alt: "",
    };
  }
  if (!deps.web && !image.vaultSource && !image.chatImage) {
    return toolFailure(
      "image-url-not-allowed",
      "Saving images from the web requires a web search scope.",
    );
  }
  if (!deps.loader)
    return toolFailure("image-download-failed", "Image copying is unavailable in this run.");

  const loaded = await deps.loader.load(image, { signal });
  if (!loaded.ok) return toolFailure(loaded.code, loaded.message, loaded.retryable);
  if (loaded.bytes.length > IMAGE_EXTRACTION_LIMITS.maxEncodedBytes) {
    return toolFailure("image-too-large", "The image is larger than the size limit.");
  }
  if (sniffImageFormat(loaded.bytes) !== loaded.format) {
    return toolFailure("image-not-image", "The loaded bytes do not match the image format.");
  }
  if (imageFormatFromPath(input.path) !== loaded.format) {
    return toolFailure(
      "invalid-path",
      `Use a file extension for the ${loaded.format} image format.`,
    );
  }
  return { ok: true as const, value: loaded.bytes };
}

export const SaveVaultImageTool = defineTool<
  SaveVaultImageDeps,
  SaveVaultImageInput,
  { path: string; embed: string }
>({
  name: SAVE_VAULT_IMAGE_TOOL,
  description:
    "Save a local image file with one source: imageId from this run, a public HTTPS image URL in a web scope, or a drawing to render as SVG. Returns an Obsidian embed. To put the image in a note, call create_note or update_note with the returned embed after saving succeeds.",
  schema: {
    path: str(MAX_PATH_CHARS, {
      required: true,
      description:
        "Vault-relative file path with a matching image extension. Drawings use .svg. Existing files are kept.",
    }),
    imageId: str(64, { description: "Image handle from the current run." }),
    url: str(2048, { description: "Direct public HTTPS image URL." }),
    drawing: raw({
      type: "object",
      description: "An original drawing made from SVG path data and optional text labels.",
      properties: {
        width: edge,
        height: edge,
        paths: {
          type: "array",
          minItems: 1,
          maxItems: limits.maxPaths,
          items: {
            type: "object",
            properties: {
              d: {
                type: "string",
                maxLength: limits.maxPathChars,
                description: "SVG path data, such as M10 10 L80 10 L45 90 Z.",
              },
              fill: paint,
              stroke: paint,
              strokeWidth: { type: "number", minimum: 0, maximum: 64 },
            },
            required: ["d"],
            additionalProperties: false,
          },
        },
        labels: {
          type: "array",
          maxItems: limits.maxLabels,
          items: {
            type: "object",
            properties: {
              x: number,
              y: number,
              text: { type: "string", maxLength: limits.maxLabelChars },
            },
            required: ["x", "y", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["width", "height", "paths"],
      additionalProperties: false,
    }),
  },
  requires: (permissions) => permissions.has(NOTE_PERMISSIONS.mutate),
  async execute(deps, input, { signal }) {
    if (
      [input.imageId, input.url, input.drawing].filter((value) => value !== undefined).length !== 1
    ) {
      return toolFailure("invalid-input", "Supply exactly one of imageId, url, or drawing.");
    }
    const { path } = input;
    if (!validatePath(path))
      return toolFailure("invalid-path", "Use a valid local image file path.");
    try {
      if (await deps.writer.exists(path)) {
        return toolFailure(
          "already-exists",
          `A file already exists at ${path}. Choose a different path.`,
        );
      }
      const bytes = await sourceBytes(deps, input, signal);
      if (!bytes.ok) return bytes;
      if (signal.aborted) throw signal.reason;
      const folder = folderOf(path);
      if (folder) await deps.writer.ensureFolder(folder);
      if (signal.aborted) throw signal.reason;
      await deps.writer.createBinaryFile(path, bytes.value, { overwrite: false });
    } catch (error) {
      if (signal.aborted) throw error;
      return toolFailure("image-save-failed", "The image could not be saved to the vault.");
    }
    return { ok: true, value: { path, embed: `![[${path}]]` } };
  },
});
