import { describe, expect, it, vi } from "vitest";

import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";
import { runPastDeadline } from "../support/timers";

describe("chat web pages", () => {
  it("keeps stored text searchable by words when the embedder is absent or fails", async () => {
    const { pages, client, settings, onWarning, fileSystem } = setup();
    const active = settings.embedding;
    const original = page("words");
    expect(await pages.save(original)).toMatchObject({ state: "words-only" });
    settings.embedding = null;
    await pages.embed("words");
    expect(onWarning).not.toHaveBeenCalled();
    settings.embedding = active;
    const error = new Error("Unavailable");
    vi.mocked(client.embed).mockRejectedValueOnce(error);
    await expect(pages.embed("words")).resolves.toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith(error);
    expect(await pages.get("words")).toMatchObject({ state: "words-only" });
    expect(await pages.text("words")).toBe(original.text);
    expect(await fileSystem.exists(`${folder}/vectors`)).toBe(false);
  });

  it("evicts oldest found pages before read pages, keeping the written and cited pages", async () => {
    const { pages } = setup({ maxBytes: 2500 });
    for (const [id, status] of [
      ["old-read", "read"],
      ["new-found", "found"],
      ["cited", "found"],
      ["old-found", "found"],
    ] as const) {
      await pages.save(page(id, { status, text: "x".repeat(200) }));
      if (id === "cited") await pages.markCited([id]);
    }
    await pages.save(page("new-found", { text: "x".repeat(200) }));
    await pages.save(page("next", { text: "y".repeat(400) }));
    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual([
      "old-read",
      "new-found",
      "cited",
      "next",
    ]);
    await pages.save(page("next", { version: "second", text: "y".repeat(1300) }));
    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual(["cited", "next"]);
    expect(await pages.size()).toBeLessThanOrEqual(2500);
  });

  it("declines an uncited page that cannot fit beside cited data", async () => {
    const { pages, fileSystem } = setup({ maxBytes: 1_000 });
    await pages.save(page("cited", { status: "read", text: "short" }));
    await pages.markCited(["cited"]);
    const expanded = page("cited", { status: "read", version: "updated", text: "x".repeat(1_200) });
    await pages.save(expanded);
    expect(await pages.size()).toBeGreaterThan(1_000);
    const before = fileSystem.filePaths();

    expect(await pages.save(page("new"))).toBeUndefined();
    expect(await pages.text("cited")).toBe(expanded.text);
    expect(fileSystem.filePaths()).toEqual(before);
  });

  it("rejects an oversized manifest before loading it and measures unexpected text files by actual bytes", async () => {
    const { pages, fileSystem, onWarning } = setup();
    const manifest = `${folder}/pages.json`;
    const text = `${folder}/pages/6f727068616e.txt`;
    await fileSystem.writeText(manifest, "invalid");
    await fileSystem.writeText(text, "café");
    const stat = fileSystem.stat.bind(fileSystem);
    const read = vi.spyOn(fileSystem, "readText");
    vi.spyOn(fileSystem, "stat").mockImplementation((path) =>
      path === manifest
        ? Promise.resolve({ kind: "file", size: 50_000_001, modifiedTime: 0 })
        : stat(path),
    );
    expect(await pages.list()).toEqual([]);
    expect(read).not.toHaveBeenCalledWith(manifest);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web pages manifest size."));
    expect(await pages.size()).toBe(50_000_006);
  });

  it("rejects a text file with a size that disagrees with the metadata before loading it", async () => {
    const { pages, fileSystem, onWarning } = setup({ maxPageChars: 12 });
    await pages.save(page("page", { text: "short" }));
    const path = `${folder}/pages/70616765.txt`;
    await fileSystem.writeText(path, "x".repeat(100));
    const read = vi.spyOn(fileSystem, "readBinary");
    expect(await pages.text("page")).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith(path);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web page text size."));
  });

  it("treats a damaged manifest as empty and clears the chat folder on the next write", async () => {
    const { pages, fileSystem, onWarning } = setup();
    const manifest = `${folder}/pages.json`;
    const orphan = `${folder}/pages/orphan.txt`;
    await fileSystem.writeText(manifest, "{ malformed");
    await fileSystem.writeText(orphan, "old text");
    expect(await pages.list()).toEqual([]);
    expect(onWarning).toHaveBeenCalledOnce();
    expect(await fileSystem.exists(orphan)).toBe(true);
    await pages.recordFailure({ ...page("failed"), error: "fetch failed" });
    expect(await fileSystem.exists(orphan)).toBe(false);
    expect(await pages.get("failed")).toMatchObject({
      state: "failed",
      bytes: 0,
      error: "fetch failed",
    });
    expect(await pages.text("failed")).toBeUndefined();
  });

  it("recovers the old text and manifest when opening after a mid-write interruption", async () => {
    const { pages, reopen, fileSystem } = setup();
    await pages.save(page("transaction", { text: "old text" }));
    const installed = deferred<void>();
    const halted = deferred<void>();
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to.endsWith("/7472616e73616374696f6e.txt")) {
        installed.resolve();
        await halted.promise;
      }
    });
    const saving = pages.save(page("transaction", { text: "new text", version: "new" }));
    await installed.promise;
    vi.mocked(fileSystem.rename).mockRestore();
    try {
      const restored = reopen().open(chatId);
      expect(await restored.get("transaction")).toMatchObject({ version: "first" });
      expect(await restored.text("transaction")).toBe("old text");
    } finally {
      halted.reject(new Error("Interrupted write"));
      await saving;
    }
  });

  it("rolls back the new page and candidate evictions when the manifest rename throws after installing", async () => {
    const { pages, reopen, fileSystem } = setup({ maxBytes: 1_000 });
    await pages.save(page("existing", { text: "a".repeat(350) }));
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename")
      .mockImplementationOnce(async (from, to) => {
        await rename(from, to);
      })
      .mockImplementation(async (from, to) => {
        await rename(from, to);
        if (to === `${folder}/pages.json`) {
          vi.mocked(fileSystem.rename).mockRestore();
          throw new Error("Backup cleanup failed after install");
        }
      });
    expect(await pages.save(page("incoming", { text: "b".repeat(350) }))).toBeUndefined();
    const restored = reopen().open(chatId);
    expect((await restored.list()).map((entry) => entry.evidenceId)).toEqual(["existing"]);
    expect(await restored.text("existing")).toBe("a".repeat(350));
  });

  it("counts an orphaned text file and cleans it on a retried remove", async () => {
    const { pages, fileSystem } = setup();
    const orphan = `${folder}/pages/6f727068616e.txt`;
    await fileSystem.writeText(orphan, "orphan");
    expect(await pages.size()).toBe(6);
    await pages.remove("orphan");
    expect(await fileSystem.exists(orphan)).toBe(false);
    expect(await pages.size()).toBe(0);
  });

  it("reads pages written under a larger platform limit and applies the local cap to new saves", async () => {
    const { pages, reopen } = setup({ maxPageChars: 100 });
    const desktopPage = page("desktop", { text: "x".repeat(40) });
    await pages.save(desktopPage);
    const mobilePages = reopen(12).open(chatId);
    expect(await mobilePages.text("desktop")).toBe(desktopPage.text);
    expect(await mobilePages.save(page("mobile", { text: desktopPage.text }))).toMatchObject({
      chars: 12,
      truncated: true,
    });
    expect(await mobilePages.text("desktop")).toBe(desktopPage.text);
  });

  it("refuses a chat id containing a path separator", () => {
    expect(() => setup().store.open("nested/chat")).toThrow("Invalid chat ID");
  });

  it("deletes the chat folder and permanently rejects writes from earlier handles", async () => {
    const { pages, store, fileSystem } = setup();
    expect(store.open(chatId)).toBe(pages);
    await pages.save(page("existing"));
    const signal = pages.background;
    await store.delete(chatId);
    expect(signal.aborted).toBe(true);
    expect(await pages.save(page("late", { status: "read" }))).toBeUndefined();
    expect(await fileSystem.exists(folder)).toBe(false);
  });

  it("returns the number of unfinished jobs when settle reaches its deadline", async () => {
    const { pages } = setup();
    const { promise, resolve } = deferred<void>();
    pages.expect(promise);
    pages.expect(Promise.resolve());
    expect(await runPastDeadline(25, () => pages.settle({ timeoutMs: 25 }))).toEqual({
      pending: 1,
    });
    resolve();
    expect(await pages.settle({ timeoutMs: 25 })).toEqual({ pending: 0 });
  });

  it("protects direct read and cited text from downgrades and preserves citations on refresh", async () => {
    const { pages } = setup();
    const original = page("kept", { status: "found" });
    await pages.save(original);
    await pages.markRead("kept");
    await pages.markCited(["kept"]);
    const copy = page("kept", {
      text: "provider copy",
      version: "copy",
      origin: "search-provider",
      status: "read",
    });
    expect(await pages.save(copy)).toMatchObject({
      version: original.version,
      status: "read",
      cited: true,
    });
    expect(
      await pages.save(page("kept", { text: "background text", version: "background" })),
    ).toMatchObject({ version: original.version });
    await pages.recordFailure({ ...original, error: "fetch failed" });
    expect(await pages.text("kept")).toBe(original.text);
    const next = page("kept", { text: "user refresh", version: "next", status: "read" });
    expect(await pages.save(next)).toMatchObject({ version: "next", status: "read", cited: true });
  });

  it("makes a pending download visible until save and keeps removed pages from returning", async () => {
    const { pages, client, fileSystem } = setup();
    const requested = deferred<void>();
    const embedded = deferred<{ model: string; embeddings: number[][] }>();
    vi.mocked(client.embed).mockImplementationOnce(() => {
      requested.resolve();
      return embedded.promise;
    });
    const download = deferred<void>();
    pages.track("removed", download.promise);
    expect(pages.pending("removed")).toBe(download.promise);
    await pages.save(page("removed", { text: "started" }));
    expect(pages.pending("removed")).toBeUndefined();
    const pending = pages.embed("removed");
    await requested.promise;
    await pages.remove("removed");
    embedded.resolve({ model: "model-a", embeddings: [[1, 0]] });
    download.resolve();
    await pending;
    expect(await fileSystem.exists(`${folder}/vectors`)).toBe(false);
    expect(await pages.save(page("removed"))).toBeUndefined();
    expect(await pages.get("removed")).toBeUndefined();
    expect(await pages.save(page("removed", { status: "read" }))).toMatchObject({ status: "read" });
  });

  it("keeps empty reads file-free, rotates the clear signal, and aborts on disposal", async () => {
    const { pages, store, fileSystem } = setup();
    expect(await pages.list()).toEqual([]);
    expect(await pages.size()).toBe(0);
    expect(await pages.text("missing")).toBeUndefined();
    expect(fileSystem.filePaths()).toEqual([]);
    const signal = pages.background;
    await pages.save(page("existing"));
    await pages.clear();
    expect(signal.aborted).toBe(true);
    expect(await pages.list()).toEqual([]);
    expect(fileSystem.filePaths()).toEqual([]);
    const next = pages.background;
    expect(next.aborted).toBe(false);
    store.dispose();
    expect(next.aborted).toBe(true);
    expect(await pages.save(page("late"))).toBeUndefined();
  });
});
