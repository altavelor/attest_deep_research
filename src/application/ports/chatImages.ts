import type { ImageWireType } from "@core/agent";

export type ChatImageOwner = { kind: "chat"; id: string } | { kind: "pending"; sessionId: string };

/** Keeps the pictures of a chat's answers; a chat that has no id yet keeps them under its session. */
export interface ChatImageStore {
  /** Returns false, writing nothing, when the picture is refused: a bad name, no room or no bytes. */
  save(
    owner: ChatImageOwner,
    id: string,
    bytes: Uint8Array,
    mimeType: ImageWireType,
  ): Promise<boolean>;
  read(
    owner: ChatImageOwner,
    id: string,
  ): Promise<{ bytes: Uint8Array; mimeType: ImageWireType } | undefined>;
  /** Moves the pictures of a pending session to the chat it was bound to; calling it again is harmless. */
  adopt(sessionId: string, chatId: string): Promise<void>;
  /** Deletes one picture; a picture that is not there is not a failure. */
  remove(owner: ChatImageOwner, id: string): Promise<void>;
  delete(owner: ChatImageOwner): Promise<void>;
  size(owner: ChatImageOwner): Promise<number>;
}
