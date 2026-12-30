import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";

export interface ChatWebSearchOptions {
  limit: number;
  evidenceIds?: readonly string[];
  hosts?: readonly string[];
  signal?: AbortSignal;
}

export interface ChatWebHit {
  evidenceId: string;
  offset: number;
  text: string;
  score: number;
}

export interface ChatWebSearchResult {
  hits: ChatWebHit[];
  matches: "meaning-and-words" | "words";
}

export interface ChatWebJobPage {
  url: string;
  finalUrl?: string;
  evidenceId?: string;
}

export interface ChatWebEmbedOptions extends ChatWebJobPage {
  background?: boolean;
}

export type ChatWebSavedDownload = Pick<ChatWebPageRecord, "version" | "fetchedAt" | "finalUrl">;
export type ChatWebDownload = Promise<ChatWebSavedDownload | void>;

export interface ChatWebPageSaveOptions {
  cited?: boolean;
  deliberate?: boolean;
}

export interface ChatWebPages {
  /** Set by a store that keeps pages for one run and cannot search them by meaning. */
  readonly direct?: boolean;
  readonly maxPageChars: number;
  readonly background: AbortSignal;
  save(
    page: ChatWebPageInput,
    signal?: AbortSignal,
    options?: ChatWebPageSaveOptions,
  ): Promise<ChatWebPageRecord | undefined>;
  embed(evidenceId: string, signal?: AbortSignal, options?: ChatWebEmbedOptions): Promise<void>;
  expect(job: Promise<void>, page?: ChatWebJobPage): void;
  track(evidenceId: string, download: ChatWebDownload): void;
  pending(evidenceId: string): ChatWebDownload | undefined;
  settle(options: {
    timeoutMs: number;
    signal?: AbortSignal;
    hosts?: readonly string[];
    evidenceIds?: readonly string[];
  }): Promise<{ pending: number }>;
  recordFailure(
    page: Pick<ChatWebPageRecord, "evidenceId" | "url" | "title" | "snippet"> & { error: string },
    signal?: AbortSignal,
  ): Promise<void>;
  get(evidenceId: string): Promise<ChatWebPageRecord | undefined>;
  text(evidenceId: string): Promise<string | undefined>;
  list(): Promise<ChatWebPageRecord[]>;
  search(query: string, options: ChatWebSearchOptions): Promise<ChatWebSearchResult>;
  markRead(evidenceId: string, signal?: AbortSignal): Promise<void>;
  markUsed(evidenceId: string, signal?: AbortSignal): Promise<void>;
  markCited(evidenceIds: readonly string[]): Promise<void>;
  remove(evidenceId: string): Promise<void>;
  /** Removes matching generations of these pages if they have gained no citation since selection. */
  pruneUnchanged(candidates: readonly ChatWebPageRecord[]): Promise<number>;
  clear(): Promise<void>;
  size(): Promise<number>;
}

export class ChatWebCopyDestinationExistsError extends Error {
  constructor(message = "Chat web page destination already exists.") {
    super(message);
    this.name = "ChatWebCopyDestinationExistsError";
  }
}

export interface ChatWebPagesStore {
  open(chatId: string): ChatWebPages;
  /** Copies the index, cleaning up owned partial output if it fails. */
  copy(
    fromChatId: string,
    toChatId: string,
    options?: { deferQuota: boolean },
  ): Promise<{ created: boolean; enforceQuota?: () => Promise<void> }>;
  delete(chatId: string): Promise<void>;
  dispose(): void | Promise<void>;
}
