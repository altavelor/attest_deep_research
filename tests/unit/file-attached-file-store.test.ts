import { describe, expect, it } from "vitest";

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { FileChatFilesLifecycle } from "@adapters/filesystem/FileChatFilesLifecycle";
import type { ChatImageOwner } from "@application/ports";
import { MemoryFileSystem } from "../support/memoryFileSystem";

const chat = (id: string): ChatImageOwner => ({ kind: "chat", id });
const pending = (sessionId: string): ChatImageOwner => ({ kind: "pending", sessionId });
const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7);

function setup() {
  const fileSystem = new MemoryFileSystem();
  const store = new FileAttachedFileStore({ fileSystem, quotaBytes: 100, maxFileBytes: 60 });
  return { fileSystem, store };
}

describe("FileAttachedFileStore", () => {
  it("saves, reads, lists and removes a chat's files within its limits and trusts nothing it reads back", async () => {
    const { store, fileSystem } = setup();

    expect(await store.save(chat("chat-1"), "one", "a.md", bytes(60))).toBe(true);
    expect(fileSystem.filePaths()).toEqual([
      ".attest/chat-files/chat-1/one.bin",
      ".attest/chat-files/chat-1/one.json",
    ]);
    expect(await store.read(chat("chat-1"), "one")).toMatchObject({
      name: "a.md",
      bytes: bytes(60),
    });
    expect(await store.save(chat("chat-1"), "two", "b.md", bytes(41))).toBe(false);
    expect(await store.save(chat("chat-1"), "two", "b.md", bytes(40))).toBe(true);
    expect(await store.list(chat("chat-1"))).toEqual([
      { id: "one", name: "a.md", bytes: 60 },
      { id: "two", name: "b.md", bytes: 40 },
    ]);
    for (const refused of [
      [chat("../x"), "a", "a.md", 1],
      [pending("../x"), "a", "a.md", 1],
      [chat("chat-2"), "../a", "a.md", 1],
      [chat("chat-2"), "a", "dir/a.md", 1],
      [chat("chat-2"), "a", "a.md", 61],
    ] as const) {
      const [owner, id, name, length] = refused;
      expect(await store.save(owner, id, name, bytes(length))).toBe(false);
    }
    await store.remove(chat("chat-1"), "two");
    expect(await store.read(chat("chat-1"), "two")).toBeUndefined();

    await fileSystem.writeText(".attest/chat-files/chat-1/one.json", '{"name":"../a.md"}');
    expect(await store.list(chat("chat-1"))).toEqual([]);
    await fileSystem.writeText(".attest/chat-files/chat-1/one.json", '{"name":"a.md"}');
    await fileSystem.writeBinary(".attest/chat-files/chat-1/one.bin", bytes(61));
    let read = 0;
    const readBinary = fileSystem.readBinary.bind(fileSystem);
    fileSystem.readBinary = async (path) => {
      read += path.endsWith(".bin") ? 1 : 0;
      return readBinary(path);
    };
    expect(await store.read(chat("chat-1"), "one")).toBeUndefined();
    expect(read).toBe(0);
  });

  it("moves a session's files into its chat within the chat's limit and sweeps pending folders before a later save", async () => {
    const { store, fileSystem } = setup();
    await store.save(pending("session-1"), "one", "a.md", bytes(30));
    await store.save(chat("chat-1"), "kept", "k.md", bytes(30));

    await store.adopt("session-1", "chat-1");

    expect((await store.read(pending("session-1"), "one"))?.bytes).toEqual(bytes(30));
    expect((await store.read(chat("chat-1"), "one"))?.bytes).toEqual(bytes(30));
    expect(await store.save(pending("session-1"), "late", "l.md", bytes(10))).toBe(true);
    expect(fileSystem.filePaths()).toContain(".attest/chat-files/chat-1/late.bin");

    await store.save(pending("session-2"), "big", "b.md", bytes(31));
    await expect(store.adopt("session-2", "chat-1")).rejects.toThrow("do not fit the limit");
    expect(fileSystem.filePaths()).toContain(".attest/chat-files-pending/session-2/big.bin");
    expect(await store.save(chat("chat-1"), "more", "m.md", bytes(1))).toBe(false);

    const lifecycle = new FileChatFilesLifecycle({ images: store, files: store });
    const swept = lifecycle.sweepPending();
    const saved = store.save(pending("session-3"), "new", "n.md", bytes(5));
    await Promise.all([swept, saved]);
    expect(fileSystem.filePaths().filter((path) => path.includes("pending"))).toEqual([
      ".attest/chat-files-pending/session-3/new.bin",
      ".attest/chat-files-pending/session-3/new.json",
    ]);
  });
});
