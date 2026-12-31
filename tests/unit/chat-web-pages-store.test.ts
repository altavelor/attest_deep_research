import { expect, it, vi } from "vitest";

import { FileChatWebPagesStore } from "@adapters/chat-web";
import type { FileSystemPort } from "@application/ports";

it("rejects unsafe IDs and a self-copy before accessing the file system", async () => {
  const access = vi.fn(() => {
    throw new Error("Unexpected file access.");
  });
  const store = new FileChatWebPagesStore({
    root: ".attest/chat-index",
    fileSystem: new Proxy({} as FileSystemPort, { get: access }),
    limits: { maxPageChars: 100, maxBytes: 100, totalBytes: 100 },
    embedding: () => null,
    mcpEmbedAllowed: () => false,
    now: () => new Date(0),
    onWarning: vi.fn(),
  });

  await expect(store.copy("../unsafe", "fork")).rejects.toThrow("Invalid chat ID.");
  await expect(store.copy("source", "../unsafe")).rejects.toThrow("Invalid chat ID.");
  await expect(store.copy("source", "source")).rejects.toThrow(
    "Cannot copy chat web pages to the same chat.",
  );
  expect(access).not.toHaveBeenCalled();
});
