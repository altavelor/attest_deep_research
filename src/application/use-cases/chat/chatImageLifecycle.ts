import type { ChatFilesLifecycle, ChatImageOwner, ChatImageStore } from "@application/ports";
import type { ImageWireType } from "@core/agent";
import { isAttachedFilePath } from "@core/chat/attachedFile";

export interface ChatImageEnvironment {
  chatImages?: ChatImageStore;
  chatFiles?: ChatFilesLifecycle;
  logError?(error: unknown): void;
}

/** A request with files from disk was not started because its files could not be moved. */
export class AttachmentMoveError extends Error {
  constructor() {
    super("The attached files could not be moved into the chat.");
    this.name = "AttachmentMoveError";
  }
}

/**
 * Tells whether a run of these paths and pictures reads stored files and so must not start
 * without them.
 */
export function requiresStoredFiles(
  contextPaths: readonly string[],
  attachments: readonly unknown[] = [],
): boolean {
  return attachments.length > 0 || contextPaths.some(isAttachedFilePath);
}

/** The owner of a session's pictures and files: its chat once it has an id, else the session. */
export function sessionImageOwner(session: {
  sessionId: string;
  chatId: string | null;
}): ChatImageOwner {
  return session.chatId === null
    ? { kind: "pending", sessionId: session.sessionId }
    : { kind: "chat", id: session.chatId };
}

/**
 * Moves what a session stored before its chat had an id into the chat's folders. A failure is
 * logged and reported as false; what was not moved stays readable from where it is.
 */
export async function adoptSessionFiles(
  environment: ChatImageEnvironment,
  sessionId: string,
  chatId: string,
): Promise<boolean> {
  if (!environment.chatFiles) return true;
  try {
    await environment.chatFiles.adopt(sessionId, chatId);
    return true;
  } catch (error) {
    environment.logError?.(error);
    return false;
  }
}

/** Deletes the pictures and files of an owner; a failure is logged and reported as false. */
export async function deleteOwnerFiles(
  environment: ChatImageEnvironment,
  owner: ChatImageOwner,
): Promise<boolean> {
  if (!environment.chatFiles) return true;
  try {
    await environment.chatFiles.delete(owner);
    return true;
  } catch (error) {
    environment.logError?.(error);
    return false;
  }
}

/** Reads a stored picture of a session's chat; anything that cannot be read is absent. */
export async function readSessionImage(
  environment: ChatImageEnvironment,
  session: { sessionId: string; chatId: string | null } | undefined,
  id: string,
): Promise<{ bytes: Uint8Array; mimeType: ImageWireType } | undefined> {
  if (!environment.chatImages || !session) return undefined;
  try {
    return await environment.chatImages.read(sessionImageOwner(session), id);
  } catch {
    return undefined;
  }
}
