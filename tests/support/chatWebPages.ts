import { vi } from "vitest";

import { FileChatWebPagesStore, type ChatWebEmbedding } from "@adapters/chat-web";
import { FileVectorIndexStore } from "@adapters/indexing";
import type { FileSystemPort } from "@application/ports";
import type { ChatWebPageInput } from "@core/chat/chatWebPage";
import { MemoryFileSystem } from "./memoryFileSystem";

const root = ".attest/chat-index";
export const chatId = "chat-1";
export const folder = `${root}/${chatId}`;

export function page(
  evidenceId: string,
  overrides: Partial<ChatWebPageInput> = {},
): ChatWebPageInput {
  return {
    evidenceId,
    url: `https://example.org/${evidenceId}`,
    finalUrl: `https://example.org/${evidenceId}`,
    title: "Page",
    snippet: "",
    contentType: "text/plain",
    version: "first",
    truncated: false,
    status: "found",
    text: "First paragraph.\r\n \r\nSecond paragraph with café.",
    ...overrides,
  };
}

export function setupChatWebPages(
  limits: { maxPageChars?: number; maxBytes?: number; totalBytes?: number } = {},
  options: {
    loadCitations?: (chatId: string) => Promise<readonly string[]>;
    retainedChatCaches?: number;
    caseInsensitive?: boolean;
    now?: () => Date;
  } = {},
) {
  const fileSystem = new MemoryFileSystem();
  const storeFileSystem = options.caseInsensitive ? caseInsensitivePaths(fileSystem) : fileSystem;
  const onWarning = vi.fn();
  const client: ChatWebEmbedding["client"] = {
    listModels: async () => [],
    embed: vi.fn(async ({ model, input }) => ({ model, embeddings: input.map(() => [1, 0]) })),
  };
  const settings: {
    embedding: ChatWebEmbedding | null;
    mcpEmbedAllowed: (serverId: string) => boolean;
  } = {
    mcpEmbedAllowed: () => true,
    embedding: {
      client,
      model: "model-a",
      key: "s/model-a",
      chunkSize: 26,
      chunkOverlap: 0,
      batchSize: 1,
    },
  };
  const capacity = {
    maxPageChars: 4_000_000,
    maxBytes: 50_000_000,
    totalBytes: 500_000_000,
    ...limits,
  };
  let time = Date.UTC(2026, 0, 1);
  const reopen = (maxPageChars?: number) =>
    new FileChatWebPagesStore({
      fileSystem: storeFileSystem,
      root,
      ...options,
      limits: maxPageChars === undefined ? capacity : { ...capacity, maxPageChars },
      embedding: () => settings.embedding,
      mcpEmbedAllowed: (serverId) => settings.mcpEmbedAllowed(serverId),
      now: options.now ?? (() => new Date(time++)),
      onWarning,
    });
  const store = reopen();
  const chunks = async (model = "s/model-a") => {
    const vectors = new FileVectorIndexStore({
      fileSystem,
      folder: `${folder}/vectors`,
      profileId: "chat-web",
      shardCount: 4,
    });
    await vectors.initialize({ embeddingModel: model, embeddingDimensions: 2 });
    return vectors.query([1, 0], 100);
  };
  return {
    fileSystem,
    store,
    reopen,
    chunks,
    pages: store.open(chatId),
    client,
    settings,
    capacity,
    onWarning,
  };
}

function caseInsensitivePaths(fileSystem: FileSystemPort): FileSystemPort {
  return new Proxy(fileSystem, {
    get(target, key: keyof FileSystemPort) {
      if (key === "rename") {
        return (from: string, to: string) => target.rename(from.toLowerCase(), to.toLowerCase());
      }
      return (path: string, ...args: unknown[]) =>
        Reflect.apply(target[key], target, [path.toLowerCase(), ...args]);
    },
  });
}
