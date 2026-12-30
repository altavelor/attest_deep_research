import type { ImageWireType } from "@core/agent";
import { isChatImageId } from "@core/media";
import { shownFileName } from "./attachedFile";

/** A picture the user attached to a question: ids of the stored file, never its bytes. */
export interface ChatAttachment {
  id: string;
  chatImage: string;
  mimeType: ImageWireType;
  width: number;
  height: number;
  bytes: number;
  name?: string;
}

export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const MAX_ATTACHMENT_INPUT_BYTES = 20 * 1024 * 1024;

const MAX_ATTACHMENT_NAME_CHARS = 120;
const WIRE_TYPES: ReadonlySet<unknown> = new Set<ImageWireType>([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

function isSize(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

export function isChatAttachment(value: unknown): value is ChatAttachment {
  if (typeof value !== "object" || value === null) return false;
  const { id, chatImage, mimeType, width, height, bytes, name } = value as Record<string, unknown>;
  return (
    isChatImageId(id) &&
    isChatImageId(chatImage) &&
    WIRE_TYPES.has(mimeType) &&
    isSize(width) &&
    isSize(height) &&
    isSize(bytes) &&
    (name === undefined ||
      (typeof name === "string" && name.length > 0 && name.length <= MAX_ATTACHMENT_NAME_CHARS))
  );
}

/**
 * Rebuilds stored attachments from untrusted data: invalid entries and fields that are not part of
 * an attachment are dropped, names are made safe to show and the number is bounded.
 */
export function readChatAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isChatAttachment)
    .slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
    .map(({ id, chatImage, mimeType, width, height, bytes, name }) => ({
      id,
      chatImage,
      mimeType,
      width,
      height,
      bytes,
      ...(name === undefined ? {} : { name: shownFileName(name) }),
    }));
}
