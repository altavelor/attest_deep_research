import { describe, expect, it } from "vitest";

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { AttachedFilesContextProvider } from "@adapters/obsidian/AttachedFilesContextProvider";
import { MemoryFileSystem } from "../support/memoryFileSystem";

describe("AttachedFilesContextProvider", () => {
  it("serves the vault and this chat's files, and fails a stored file it cannot answer for", async () => {
    const store = new FileAttachedFileStore({ fileSystem: new MemoryFileSystem() });
    await store.save({ kind: "chat", id: "chat-1" }, "one", "a.md", new Uint8Array([104, 105]));
    await store.save({ kind: "chat", id: "chat-2" }, "two", "b.md", new Uint8Array([1]));
    const provider = new AttachedFilesContextProvider({
      vault: {
        listPaths: async () => ["Notes/a.md"],
        readFile: async () => "vault text",
        getSize: async () => 10,
        getModifiedTime: async () => 20,
      },
      store,
      getOwner: () => ({ kind: "chat", id: "chat-1" }),
    });
    const path = "attest-file:one/a.md";

    expect(await provider.listPaths()).toEqual(["Notes/a.md", path]);
    expect(await provider.readFile("Notes/a.md")).toBe("vault text");
    expect(await provider.getSize("Notes/a.md")).toBe(10);
    expect(await provider.getModifiedTime("Notes/a.md")).toBe(20);
    expect(new TextDecoder().decode((await provider.readFile(path)) as ArrayBuffer)).toBe("hi");
    expect(await provider.getSize(path)).toBe(2);
    expect(await provider.getModifiedTime(path)).toBeGreaterThan(0);
    for (const missing of ["attest-file:none/a.md", "attest-file:one/a.pdf"]) {
      await expect(provider.readFile(missing)).rejects.toThrow(
        "The attached file is no longer available.",
      );
      expect(await provider.getSize(missing)).toBe(0);
    }
  });
});
