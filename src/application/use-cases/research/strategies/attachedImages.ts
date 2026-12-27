import type {
  ChatImageOwner,
  ChatImageStore,
  FigureRegistry,
  PictureLoader,
} from "@application/ports";
import type { ChatImagePart, ImageWireType } from "@core/agent";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import type { AttachedImageListing } from "@core/research";

const MAX_LISTED_ATTACHMENTS = 12;
const BASE64_CHUNK = 0x8000;

export interface ChatImageSource {
  store: ChatImageStore;
  owner: ChatImageOwner;
}

/** A picture attached to the question, read from the chat's storage and ready to be sent. */
export interface UserImage {
  attachment: ChatAttachment;
  part: ChatImagePart;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(binary);
}

/** Reads the pictures of a question; one that cannot be read fails the run instead of being left out. */
export async function loadUserImages(
  source: ChatImageSource | undefined,
  attachments: readonly ChatAttachment[] = [],
): Promise<UserImage[]> {
  return Promise.all(
    attachments.map(async (attachment, index) => {
      const stored = await source?.store.read(source.owner, attachment.chatImage);
      if (!stored) {
        throw new Error("An attached image could not be read. Attach it again and resend.");
      }
      const { width, height } = attachment;
      return {
        attachment,
        part: {
          handle: `img_${index + 1}`,
          mimeType: stored.mimeType,
          base64: toBase64(stored.bytes),
          width,
          height,
        },
      };
    }),
  );
}

/**
 * Gives the chat's attached pictures handles of this run, those of the question first. Of the
 * earlier ones only the newest are kept, so that no more than twelve are listed in all.
 */
export function registerAttachedImages(
  registry: FigureRegistry,
  current: readonly UserImage[],
  earlier: readonly ChatAttachment[] = [],
): { userImages: ChatImagePart[]; attachedImages: AttachedImageListing[] } {
  const listing = (
    attachment: ChatAttachment,
    handle: string,
    turn: AttachedImageListing["turn"],
  ): AttachedImageListing => ({
    handle,
    turn,
    ...(attachment.name ? { name: attachment.name } : {}),
  });
  const userImages = current.map(({ attachment, part }) => ({
    ...part,
    handle: registry.registerAttachment(attachment) || part.handle,
  }));
  const sent = new Set(current.map(({ attachment }) => attachment.chatImage));
  const unique = new Map<string, ChatAttachment>();
  for (const attachment of earlier) {
    if (!sent.has(attachment.chatImage)) unique.set(attachment.chatImage, attachment);
  }
  const room = MAX_LISTED_ATTACHMENTS - current.length;
  const before = [...unique.values()].slice(-room).flatMap((attachment) => {
    const handle = registry.registerAttachment(attachment);
    return handle ? [listing(attachment, handle, "earlier")] : [];
  });
  return {
    userImages,
    attachedImages: [
      ...before,
      ...current.map(({ attachment }, index) =>
        listing(attachment, userImages[index].handle, "current"),
      ),
    ],
  };
}

const FORMATS: Readonly<Record<ImageWireType, "jpeg" | "png" | "webp">> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Reads a stored picture of the chat for its candidate and leaves every other one to `base`. */
export function attachmentPictureLoader(
  base: PictureLoader,
  source: ChatImageSource | undefined,
): PictureLoader {
  return {
    async load(candidate, options) {
      if (candidate.chatImage === undefined) return base.load(candidate, options);
      const stored = await source?.store.read(source.owner, candidate.chatImage);
      if (!stored) {
        return {
          ok: false,
          code: "image-download-failed",
          message: "The attached image is no longer stored.",
          retryable: false,
        };
      }
      return { ok: true, bytes: stored.bytes, format: FORMATS[stored.mimeType] };
    },
  };
}
