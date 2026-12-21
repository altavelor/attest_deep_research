import type { ChatImageOwner, ChatImageStore } from "@application/ports";
import type { ImageWireType } from "@core/agent";

export interface ChatImageEnvironment {
  chatImages?: ChatImageStore;
  logError?(error: unknown): void;
}

/** The owner of a session's pictures: its chat once it has an id, else the session itself. */
export function sessionImageOwner(session: {
  sessionId: string;
  chatId: string | null;
}): ChatImageOwner {
  return session.chatId === null
    ? { kind: "pending", sessionId: session.sessionId }
    : { kind: "chat", id: session.chatId };
}

/**
 * Moves the pictures a session kept before its chat had an id into the chat's folder. A failure
 * is logged and reported as false; the pictures stay readable from where they are.
 */
export async function adoptSessionImages(
  environment: ChatImageEnvironment,
  sessionId: string,
  chatId: string,
): Promise<boolean> {
  if (!environment.chatImages) return true;
  try {
    await environment.chatImages.adopt(sessionId, chatId);
    return true;
  } catch (error) {
    environment.logError?.(error);
    return false;
  }
}

/** Deletes the pictures of an owner; a failure is logged and reported as false. */
export async function deleteOwnerImages(
  environment: ChatImageEnvironment,
  owner: ChatImageOwner,
): Promise<boolean> {
  if (!environment.chatImages) return true;
  try {
    await environment.chatImages.delete(owner);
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
