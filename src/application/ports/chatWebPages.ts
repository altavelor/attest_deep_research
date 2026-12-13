import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";

export interface ChatWebPages {
  readonly maxPageChars: number;
  readonly background: AbortSignal;
  save(page: ChatWebPageInput): Promise<ChatWebPageRecord | undefined>;
  embed(evidenceId: string, signal?: AbortSignal): Promise<void>;
  expect(job: Promise<void>): void;
  track(evidenceId: string, download: Promise<void>): void;
  pending(evidenceId: string): Promise<void> | undefined;
  settle(options: { timeoutMs: number; signal?: AbortSignal }): Promise<{ pending: number }>;
  recordFailure(
    page: Pick<ChatWebPageRecord, "evidenceId" | "url" | "title" | "snippet"> & { error: string },
  ): Promise<void>;
  get(evidenceId: string): Promise<ChatWebPageRecord | undefined>;
  text(evidenceId: string): Promise<string | undefined>;
  list(): Promise<ChatWebPageRecord[]>;
  markRead(evidenceId: string): Promise<void>;
  markCited(evidenceIds: readonly string[]): Promise<void>;
  remove(evidenceId: string): Promise<void>;
  clear(): Promise<void>;
  size(): Promise<number>;
}

export interface ChatWebPagesStore {
  open(chatId: string): ChatWebPages;
  delete(chatId: string): Promise<void>;
  dispose(): void;
}
