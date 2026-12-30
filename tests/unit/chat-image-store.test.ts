import { describe, expect, it } from "vitest";

import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import type { ChatImageOwner } from "@application/ports";
import { jpegBytes, pngBytes } from "../support/imageBytes";
import { MemoryFileSystem } from "../support/memoryFileSystem";

const chat = (id: string): ChatImageOwner => ({ kind: "chat", id });
const pending = (sessionId: string): ChatImageOwner => ({ kind: "pending", sessionId });

function setup(quotaBytes = 1_000) {
  const fileSystem = new MemoryFileSystem();
  const store = new FileChatImageStore({ fileSystem, quotaBytes });
  return { fileSystem, store };
}

describe("FileChatImageStore", () => {
  it("saves, reads and deletes a picture of a chat within its quota and refuses what could escape the store", async () => {
    const { store, fileSystem } = setup();
    const jpeg = jpegBytes(10, 10, 200);

    expect(await store.save(chat("chat-1"), "page_1", jpeg, "image/jpeg")).toBe(true);
    expect(fileSystem.filePaths()).toEqual([".attest/chat-images/chat-1/page_1.jpg"]);
    expect(await store.read(chat("chat-1"), "page_1")).toEqual({
      bytes: jpeg,
      mimeType: "image/jpeg",
    });
    expect(await store.size(chat("chat-1"))).toBe(200);

    expect(await store.save(chat("chat-1"), "page_2", jpegBytes(10, 10, 801), "image/jpeg")).toBe(
      false,
    );
    expect(await store.save(chat("chat-1"), "page_3", jpegBytes(10, 10, 800), "image/jpeg")).toBe(
      true,
    );

    const refused: Array<[ChatImageOwner, string, Uint8Array<ArrayBuffer>, "image/jpeg"]> = [
      [chat("../chat-1"), "a", jpeg, "image/jpeg"],
      [chat("chat/1"), "a", jpeg, "image/jpeg"],
      [chat("a".repeat(129)), "a", jpeg, "image/jpeg"],
      [pending("../x"), "a", jpeg, "image/jpeg"],
      [chat("chat-2"), "../a", jpeg, "image/jpeg"],
      [chat("chat-2"), "a.b", jpeg, "image/jpeg"],
      [chat("chat-2"), "a".repeat(65), jpeg, "image/jpeg"],
      [chat("chat-2"), "a", new Uint8Array(), "image/jpeg"],
      [chat("chat-2"), "a", pngBytes(5, 5), "image/jpeg"],
    ];
    for (const [owner, id, bytes, type] of refused) {
      expect(await store.save(owner, id, bytes, type)).toBe(false);
    }
    expect(await store.read(chat("chat-1"), "../page_1")).toBeUndefined();
    expect(await store.read(chat("../chat-1"), "page_1")).toBeUndefined();
    expect(fileSystem.filePaths()).toHaveLength(2);

    await store.save(chat("chat-2"), "other", jpeg, "image/jpeg");
    await store.remove(chat("chat-1"), "../chat-2/other");
    expect(await store.read(chat("chat-2"), "other")).toBeDefined();
    await store.remove(chat("chat-2"), "other");
    await store.remove(chat("chat-1"), "page_3");
    expect(await store.read(chat("chat-1"), "page_3")).toBeUndefined();
    expect(fileSystem.filePaths()).toHaveLength(1);
    expect(await store.save(chat("chat-1"), "page_3", jpegBytes(10, 10, 800), "image/jpeg")).toBe(
      true,
    );

    await fileSystem.writeBinary(".attest/chat-images/chat-1/fake.png", jpeg);
    expect(await store.read(chat("chat-1"), "fake")).toBeUndefined();

    await store.delete(chat("chat-1"));
    expect(fileSystem.filePaths()).toEqual([]);
    await expect(store.delete(chat("../x"))).rejects.toThrow("Invalid chat image owner.");
  });

  it("moves the pictures of a pending session to its chat, reading them before, during and after", async () => {
    const { store, fileSystem } = setup();
    const png = pngBytes(8, 8, 100);
    await store.save(pending("session-1"), "one", png, "image/png");
    await store.save(chat("chat-1"), "kept", png, "image/png");
    await fileSystem.writeText(".attest/chat-images-pending/session-1/notes.txt", "foreign");
    expect(await store.read(pending("session-1"), "one")).toMatchObject({ mimeType: "image/png" });

    const rename = fileSystem.rename.bind(fileSystem);
    fileSystem.rename = async () => {
      throw new Error("disk full");
    };
    await expect(store.adopt("session-1", "chat-1")).rejects.toThrow("disk full");
    expect(fileSystem.filePaths()).toContain(".attest/chat-images-pending/session-1/one.png");
    expect((await store.read(chat("chat-1"), "one"))?.bytes).toEqual(png);
    expect((await store.read(pending("session-1"), "one"))?.bytes).toEqual(png);

    fileSystem.rename = rename;
    await store.adopt("session-1", "chat-1");
    await store.adopt("session-1", "chat-1");
    expect(fileSystem.filePaths()).toEqual([
      ".attest/chat-images/chat-1/kept.png",
      ".attest/chat-images/chat-1/one.png",
    ]);
    expect((await store.read(pending("session-1"), "one"))?.bytes).toEqual(png);
    await expect(store.adopt("../x", "chat-1")).rejects.toThrow("Invalid chat image owner.");
  });

  it("forgets where a deleted pending session was moved", async () => {
    const { store } = setup();
    const png = pngBytes(8, 8, 50);
    await store.save(pending("session-1"), "one", png, "image/png");
    await store.adopt("session-1", "chat-1");

    await store.delete(pending("session-1"));

    expect(await store.read(pending("session-1"), "one")).toBeUndefined();
    expect((await store.read(chat("chat-1"), "one"))?.bytes).toEqual(png);
  });

  it("removes a chat's pending pictures with it and sweeps every pending folder but no chat folder", async () => {
    const { store, fileSystem } = setup();
    const png = pngBytes(8, 8, 50);
    await store.save(pending("session-1"), "one", png, "image/png");
    await store.save(pending("session-2"), "two", png, "image/png");
    await store.save(chat("chat-9"), "nine", png, "image/png");
    fileSystem.rename = async () => {
      throw new Error("disk full");
    };
    await store.adopt("session-1", "chat-1").catch(() => undefined);

    await store.delete(chat("chat-1"));
    expect(fileSystem.filePaths()).toEqual([
      ".attest/chat-images-pending/session-2/two.png",
      ".attest/chat-images/chat-9/nine.png",
    ]);

    await store.sweepPending();
    expect(fileSystem.filePaths()).toEqual([".attest/chat-images/chat-9/nine.png"]);
    await store.delete(pending("session-2"));
    expect(await store.size(pending("session-2"))).toBe(0);
  });
});
