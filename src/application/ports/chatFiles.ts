import type { AttachedFileRef } from "@core/chat/attachedFile";
import type { ChatImageOwner } from "./chatImages";

/** Keeps the files a user added from disk; a chat that has no id yet keeps them under its session. */
export interface AttachedFileStore {
  /** Returns false, keeping nothing, when the file is refused or cannot be written. */
  save(owner: ChatImageOwner, id: string, name: string, bytes: Uint8Array): Promise<boolean>;
  read(
    owner: ChatImageOwner,
    id: string,
  ): Promise<{ name: string; bytes: Uint8Array; savedAt: number } | undefined>;
  list(owner: ChatImageOwner): Promise<AttachedFileRef[]>;
  remove(owner: ChatImageOwner, id: string): Promise<void>;
}

/** Ties everything stored for a chat, pictures and files, to the life of the chat. */
export interface ChatFilesLifecycle {
  /** Moves what a pending session stored to the chat it was bound to; calling it again is harmless. */
  adopt(sessionId: string, chatId: string): Promise<void>;
  /** Copies an owner’s stored files to a new chat. Returns cleanup for the files it created. */
  copy(source: ChatImageOwner, chatId: string): Promise<() => Promise<void>>;
  delete(owner: ChatImageOwner): Promise<void>;
  /** Removes every pending folder; it must run before the first save of a plugin load. */
  sweepPending(): Promise<void>;
}
