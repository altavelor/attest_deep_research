import { describe, expect, it, vi } from "vitest";

import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { FileVectorIndexStore } from "@adapters/indexing";
import { copyChatWebFolder } from "../../src/adapters/chat-web/ChatWebFolderCopy";
import { deferred } from "../support/subAgentSessions";
import { eventually, settle } from "../support/async";

describe("chat web page copies", () => {
  const target = ".attest/chat-index/fork";

  it("copies the complete index byte for byte, excluding staged files", async () => {
    const { store, pages, fileSystem } = setup();
    await pages.save(page("kept"), undefined, { cited: true });
    await pages.embed("kept");
    await pages.save(page("removed"));
    await pages.remove("removed");
    await fileSystem.writeBinary(`${folder}/.pending/staged`, new Uint8Array([255]));
    const source = await Promise.all(
      fileSystem
        .filePaths()
        .map(async (path) => ({ path, bytes: await fileSystem.readBinary(path) })),
    );
    const committed = source.filter(({ path }) => !path.startsWith(`${folder}/.pending/`));
    const list = fileSystem.list.bind(fileSystem);
    vi.spyOn(fileSystem, "list").mockImplementation(async (path) => {
      const entries = await list(path);
      if (path !== folder) return entries;
      return [
        ...entries,
        ...["pages/missing.txt", "vectors\\missing.bin", "invalid..name"].map((name) => ({
          name,
          path: name,
          kind: "file" as const,
        })),
      ];
    });
    const measured = `${target}-measured`;
    const byteCount = committed.reduce((sum, { bytes }) => sum + bytes.byteLength, 0);
    expect(await copyChatWebFolder(fileSystem, folder, measured)).toBe(byteCount);
    await fileSystem.removeFolder(measured, { recursive: true });

    await store.copy(chatId, "fork");

    expect(fileSystem.filePaths().filter((path) => path.startsWith(`${target}/`))).toEqual(
      committed.map(({ path }) => target + path.slice(folder.length)),
    );
    for (const { path, bytes } of committed) {
      expect(await fileSystem.readBinary(target + path.slice(folder.length))).toEqual(bytes);
    }
    for (const { path, bytes } of source) {
      expect(await fileSystem.readBinary(path)).toEqual(bytes);
    }
    expect(await store.open("fork").text("kept")).toBe(page("kept").text);
    await store.delete("fork");
    expect(await fileSystem.exists(target)).toBe(false);
  });

  it("leaves no destination folder when the source has no index", async () => {
    const { store, fileSystem } = setup();

    await store.copy(chatId, "fork");

    expect(await fileSystem.exists(target)).toBe(false);
  });

  it("removes the partial destination and preserves the write error if a file copy fails", async () => {
    const { store, pages, fileSystem } = setup();
    await pages.save(page("kept"));
    await pages.embed("kept");
    const originalWrite = fileSystem.writeBinary.bind(fileSystem);
    const failure = new Error("Index write failed.");
    let copied = 0;
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      if (path.startsWith(`${target}/`) && ++copied === 2) throw failure;
      await originalWrite(path, bytes);
    });

    await expect(store.copy(chatId, "fork")).rejects.toBe(failure);

    expect(copied).toBe(2);
    expect(await fileSystem.exists(target)).toBe(false);
    expect(await pages.text("kept")).toBe(page("kept").text);
  });

  it("refuses to copy source files while a recovery journal exists and leaves the journal in place", async () => {
    const { reopen, fileSystem, pages } = setup();
    await pages.save(page("kept"));
    const journal = `${folder}/.pending/journal.json`;
    const content = JSON.stringify([{ path: "pages.json", restore: true }]);
    await fileSystem.writeText(journal, content);

    await expect(reopen().copy(chatId, "fork")).rejects.toThrow(
      "Chat web pages have an unfinished transaction.",
    );

    expect(await fileSystem.readText(journal)).toBe(content);
    expect(await fileSystem.exists(target)).toBe(false);
  });

  it("refuses competing copies and preserves an existing destination index", async () => {
    const { store, fileSystem, pages } = setup();
    await pages.save(page("source"));
    const copying = store.copy(chatId, "fork");
    await expect(store.copy(chatId, "fork")).rejects.toThrow(
      "Chat web page destination already exists.",
    );
    await copying;
    const manifest = await fileSystem.readBinary(`${target}/pages.json`);
    await pages.save(page("new"));

    await expect(store.copy(chatId, "fork")).rejects.toThrow(
      "Chat web page destination already exists.",
    );

    expect(await fileSystem.readBinary(`${target}/pages.json`)).toEqual(manifest);
  });

  it("lets an existing handle and a chained copy read the complete destination", async () => {
    const { store, fileSystem, pages } = setup();
    const destination = store.open("fork");
    expect(await destination.text("source")).toBeUndefined();
    await pages.save(page("source"));
    const expectedSize = 2 * (await store.totalSize());
    const started = deferred<void>();
    const finish = deferred<void>();
    const write = fileSystem.writeBinary.bind(fileSystem);
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      if (path.startsWith(`${target}/pages/`)) {
        started.resolve();
        await finish.promise;
      }
      await write(path, bytes);
    });

    const copying = store.copy(chatId, "fork");
    await started.promise;
    const reading = destination.text("source");
    const measuring = store.totalSize();
    const chaining = store.copy("fork", "next-fork");
    await settle(2);
    finish.resolve();
    await Promise.all([copying, chaining]);

    expect(await reading).toBe(page("source").text);
    expect(await measuring).toBeGreaterThanOrEqual(expectedSize);
    expect(await store.open("next-fork").text("source")).toBe(page("source").text);
  });

  it("preserves a destination save queued during a failing copy", async () => {
    const { store, fileSystem, pages } = setup();
    await pages.save(page("source"));
    const reading = deferred<void>();
    const finish = deferred<void>();
    const list = fileSystem.list.bind(fileSystem);
    vi.spyOn(fileSystem, "list").mockImplementation(async (path) => {
      if (path === folder) {
        reading.resolve();
        await finish.promise;
      }
      return list(path);
    });
    const write = fileSystem.writeBinary.bind(fileSystem);
    const failure = new Error("Index copy failed.");
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      if (path.startsWith(`${target}/pages/`)) throw failure;
      await write(path, bytes);
    });

    const copying = expect(store.copy(chatId, "fork")).rejects.toBe(failure);
    await reading.promise;
    const destination = store.open("fork");
    const saving = destination.recordFailure({ ...page("own"), error: "Fetch failed." });
    await settle(2);
    finish.resolve();
    await Promise.all([copying, saving]);

    expect(await destination.get("own")).toMatchObject({ state: "failed" });
    expect(await destination.get("source")).toBeUndefined();
  });

  it("serializes deletion through a differently cased ID on a case-insensitive vault", async () => {
    const { store, pages, fileSystem } = setup({}, { caseInsensitive: true });
    await pages.save(page("source"));
    const alias = store.open("FORK");
    expect(await alias.text("source")).toBeUndefined();
    const writing = deferred<void>();
    const finish = deferred<void>();
    const write = fileSystem.writeBinary.bind(fileSystem);
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      if (path === `${target}/pages.json`) {
        writing.resolve();
        await finish.promise;
      }
      await write(path, bytes);
    });

    const copying = store.copy(chatId, "fork");
    await writing.promise;
    const reading = alias.text("source");
    const deleting = store.delete("FORK");
    await settle(2);
    finish.resolve();
    await Promise.all([copying, deleting]);

    expect(await reading).toBe(page("source").text);
    expect(await fileSystem.exists(target)).toBe(false);
  });

  it("preserves distinct stored paths on a case-sensitive vault", async () => {
    const { store, pages, fileSystem } = setup();
    const uppercase = store.open("FORK");
    await uppercase.save(page("upper"));
    await pages.save(page("source"));

    await store.copy(chatId, "fork");

    const lowercase = store.open("fork");
    expect(await uppercase.text("upper")).toBe(page("upper").text);
    expect(await lowercase.text("source")).toBe(page("source").text);
    await store.delete("FORK");
    expect(await fileSystem.exists(target)).toBe(true);
    expect(await lowercase.save(page("new"))).toMatchObject({ evidenceId: "new" });
  });

  it("opens a writable copied destination after deleting an earlier handle", async () => {
    const { store, pages } = setup();
    const earlier = store.open("fork");
    await store.delete("fork");
    await pages.save(page("source"));

    await store.copy(chatId, "fork");

    const fork = store.open("fork");
    expect(await fork.text("source")).toBe(page("source").text);
    expect(await fork.save(page("new"))).toMatchObject({ evidenceId: "new" });
    expect(await earlier.save(page("late"))).toBeUndefined();
  });

  it("waits for an in-flight write to roll back when disposing the store", async () => {
    const { store, pages, fileSystem } = setup();
    await pages.save(page("source"));
    const writing = deferred<void>();
    const finish = deferred<void>();
    const write = fileSystem.writeBinary.bind(fileSystem);
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      if (path === `${target}/pages.json`) {
        writing.resolve();
        await finish.promise;
      }
      await write(path, bytes);
    });

    const copying = store.copy(chatId, "fork").catch((error: unknown) => error);
    await writing.promise;
    const disposed = vi.fn();
    const disposing = Promise.resolve(store.dispose()).then(disposed);
    await settle(2);
    const resolvedBeforeCleanup = disposed.mock.calls.length;
    finish.resolve();
    await disposing;

    expect(resolvedBeforeCleanup).toBe(0);
    expect(await copying).toMatchObject({ name: "AbortError" });
    expect(await fileSystem.exists(target)).toBe(false);
    await expect(store.copy(chatId, "after-disposal")).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("removes only the files the failed copy created", async () => {
    const { store, fileSystem, pages } = setup();
    await pages.save(page("source"));
    const write = fileSystem.writeBinary.bind(fileSystem);
    const other = `${target}/independent.txt`;
    const failure = new Error("Index copy failed after writing.");
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      await write(path, bytes);
      if (path === `${target}/pages.json`) {
        await write(other, new TextEncoder().encode("independent data"));
        throw failure;
      }
    });

    await expect(store.copy(chatId, "fork")).rejects.toBe(failure);

    expect(fileSystem.filePaths().filter((path) => path.startsWith(`${target}/`))).toEqual([other]);
    expect(await fileSystem.readText(other)).toBe("independent data");
  });

  it.each([target, `${target}/pages`])(
    "cleans up when creating %s takes effect before rejecting",
    async (failedPath) => {
      const { store, fileSystem, pages } = setup();
      await pages.save(page("source"));
      const other = `${target}-unrelated/keep.txt`;
      await fileSystem.writeText(other, "independent data");
      const create = fileSystem.createFolder.bind(fileSystem);
      const failure = new Error("Folder creation failed.");
      const failing = vi.spyOn(fileSystem, "createFolder").mockImplementation(async (path) => {
        await create(path);
        if (path === failedPath) throw failure;
      });

      await expect(store.copy(chatId, "fork")).rejects.toBe(failure);
      expect(await fileSystem.exists(target)).toBe(false);
      expect(await pages.text("source")).toBe(page("source").text);
      expect(await fileSystem.readText(other)).toBe("independent data");

      failing.mockRestore();
      await store.copy(chatId, "fork");
      expect(await store.open("fork").text("source")).toBe(page("source").text);
    },
  );

  it.each([
    ["pages.json", 50_000_000],
    ["pages/61.txt", 12_000_000],
    ["vectors/manifest.json", 64_000],
    ["vectors/shard.bin", 50_000_000],
  ])("refuses an oversized %s before reading it", async (path, limit) => {
    const { store, fileSystem } = setup();
    const source = `${folder}/${path}`;
    await fileSystem.writeText(source, "a");
    const stat = fileSystem.stat.bind(fileSystem);
    vi.spyOn(fileSystem, "stat").mockImplementation(async (path) =>
      path === source ? { kind: "file", size: limit + 1, modifiedTime: 0 } : stat(path),
    );
    const read = vi.spyOn(fileSystem, "readBinary");

    await expect(store.copy(chatId, "fork")).rejects.toThrow("Invalid chat web file size.");

    expect(read).not.toHaveBeenCalledWith(source);
    expect(await fileSystem.exists(target)).toBe(false);
  });

  it("refuses a source whose read returns a different byte count than its stat", async () => {
    const { store, fileSystem } = setup();
    const source = `${folder}/pages.json`;
    await fileSystem.writeText(source, "a");
    vi.spyOn(fileSystem, "readBinary").mockResolvedValueOnce(Uint8Array.of(1, 2));

    await expect(store.copy(chatId, "fork")).rejects.toThrow(
      "Chat web file size changed during copy.",
    );

    expect(await fileSystem.exists(target)).toBe(false);
  });
});

describe("chat web page vector storage", () => {
  it("reads back saved UTF-8 text and embeds its exact slices at each offset", async () => {
    const { pages, reopen, chunks, fileSystem, client } = setup();
    const original = page("read-page");
    await pages.save(original);
    await pages.embed(original.evidenceId);

    const restored = reopen().open(chatId);
    expect(await restored.text(original.evidenceId)).toBe(original.text);
    const indexed = await chunks();
    expect(indexed.length).toBeGreaterThan(1);
    for (const chunk of indexed) {
      const start = Number(chunk.id.split("#")[1]);
      expect(chunk.text).toBe(original.text.slice(start, start + chunk.text.length));
      expect(chunk.source).toMatchObject({
        kind: "web",
        id: original.evidenceId,
        url: original.url,
      });
      expect(chunk.contentHash).toBe(original.version);
    }
    expect(client.embed).toHaveBeenCalledTimes(indexed.length);
    expect(await restored.get(original.evidenceId)).toMatchObject({
      state: "indexed",
      chunks: indexed.length,
    });
    const sizes = await Promise.all(
      fileSystem.filePaths().map(async (path) => (await fileSystem.stat(path))!.size),
    );
    expect(await restored.size()).toBe(sizes.reduce((total, size) => total + size, 0));
  });

  it("replaces a version, drops its previous chunks, and skips duplicate embedding", async () => {
    const { pages, chunks, client } = setup();
    await pages.save(page("refresh"));
    await pages.embed("refresh");
    const next = page("refresh", { text: "replacement", version: "second" });
    expect(await pages.save(next)).toMatchObject({ state: "words-only", chunks: 0 });
    expect(await chunks()).toEqual([]);
    await pages.embed("refresh");
    vi.mocked(client.embed).mockClear();
    await pages.save(next);
    await pages.embed("refresh");

    expect(await pages.list()).toHaveLength(1);
    expect(await chunks()).toEqual([
      expect.objectContaining({ text: "replacement", contentHash: "second" }),
    ]);
    expect(client.embed).not.toHaveBeenCalled();
  });

  it("clears the old vectors on a changed embedding model and keeps page texts", async () => {
    const { pages, chunks, settings } = setup();
    for (const id of ["old-a", "old-b"]) {
      await pages.save(page(id));
      await pages.embed(id);
    }
    settings.embedding!.model = "model-b";
    settings.embedding!.key = "s/model-b";
    await pages.embed("old-a");

    expect(await pages.get("old-b")).toMatchObject({ state: "words-only", chunks: 0 });
    expect(await pages.text("old-b")).toBe(page("old-b").text);
    expect(new Set((await chunks("s/model-b")).map((chunk) => chunk.source.id))).toEqual(
      new Set(["old-a"]),
    );
  });

  it("clears the old vectors when a model of the same name is chosen on another server", async () => {
    const { pages, reopen, chunks, settings } = setup();
    for (const id of ["old-a", "old-b"]) {
      await pages.save(page(id));
      await pages.embed(id);
    }
    settings.embedding!.key = "other/model-a";
    const reopened = reopen();
    await reopened.open(chatId).embed("old-a");

    expect(await reopened.open(chatId).get("old-b")).toMatchObject({ state: "words-only" });
    expect(new Set((await chunks("other/model-a")).map((chunk) => chunk.source.id))).toEqual(
      new Set(["old-a"]),
    );
  });

  it("leaves uncited pages in place when cited vectors prevent admission after projected eviction", async () => {
    const { pages, capacity, chunks } = setup();
    await pages.save(page("cited", { status: "read", text: "cited content" }));
    await pages.markCited(["cited"]);
    await pages.embed("cited");
    capacity.maxBytes = (await pages.size()) + 600;
    expect(await pages.save(page("saved", { text: "x".repeat(150) }))).toBeDefined();

    expect(await pages.save(page("declined", { text: "y".repeat(500) }))).toBeUndefined();
    expect(await pages.text("saved")).toBe("x".repeat(150));
    expect((await chunks()).map((chunk) => chunk.source.id)).toEqual(["cited"]);
  });

  it("counts space released by the replaced page's stale vectors before admitting its text", async () => {
    const { pages, capacity, fileSystem } = setup();
    await pages.save(page("refresh", { status: "read", text: "previous" }));
    await pages.embed("refresh");
    capacity.maxBytes = await pages.size();
    expect(
      await pages.save(
        page("refresh", { status: "read", version: "updated", text: "n".repeat(1000) }),
      ),
    ).toMatchObject({ state: "words-only", version: "updated" });
    expect(fileSystem.filePaths().filter((path) => path.startsWith(`${folder}/vectors/`))).toEqual(
      [],
    );
  });

  it("keeps previous vectors after an interrupted commit and indexes the new page on retry", async () => {
    const { pages, fileSystem, chunks, onWarning } = setup();
    await pages.save(page("stable", { text: "first" }));
    await pages.embed("stable");
    await pages.save(page("interrupted", { text: "second" }));
    const rename = fileSystem.rename.bind(fileSystem);
    const error = new Error("Interrupted vector commit");
    let fail = true;
    vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
      if (fail && to === `${folder}/vectors/manifest.json`) {
        fail = false;
        throw error;
      }
      await rename(from, to);
    });

    await expect(pages.embed("interrupted")).resolves.toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith(error);
    expect(await pages.get("interrupted")).toMatchObject({ state: "words-only" });
    expect(await pages.text("interrupted")).toBe("second");
    await pages.embed("interrupted");
    expect(await pages.get("stable")).toMatchObject({ state: "indexed" });
    expect((await chunks()).map((chunk) => chunk.source.id).sort()).toEqual([
      "interrupted",
      "stable",
    ]);
  });

  it("drops both a save and a failure cancelled while waiting for the store queue", async () => {
    const { pages, fileSystem, reopen } = setup();
    const committing = deferred<void>();
    const allowCommit = deferred<void>();
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
      if (to.endsWith("/.pending/journal.json")) {
        committing.resolve();
        await allowCommit.promise;
      }
      await rename(from, to);
    });
    const committed = pages.save(page("committed"));
    await committing.promise;

    const stop = new AbortController();
    const save = pages.save(page("cancelled-save"), stop.signal);
    const failure = pages.recordFailure(
      { ...page("cancelled-failure"), error: "Offline." },
      stop.signal,
    );
    stop.abort();
    allowCommit.resolve();
    await Promise.all([committed, save, failure]);

    expect((await reopen().open(chatId).list()).map(({ evidenceId }) => evidenceId)).toEqual([
      "committed",
    ]);
  });

  it("settles only downloads and embeddings with visible requested and final hosts", async () => {
    const { pages } = setup();
    const allowed = deferred<void>();
    const foreign = deferred<void>();
    const redirected = deferred<void>();
    const hosts = ["example.org"];
    pages.expect(allowed.promise, { url: "https://example.org/article" });
    pages.expect(foreign.promise, { url: "https://example.net/" });
    pages.expect(redirected.promise, {
      url: "https://example.org/redirect",
      finalUrl: "https://example.net/",
    });
    expect(await pages.settle({ timeoutMs: 0, hosts })).toEqual({ pending: 1 });

    const settling = pages.settle({ timeoutMs: 1, hosts });
    allowed.resolve();
    expect(await settling).toEqual({ pending: 0 });
    expect(await pages.settle({ timeoutMs: 0 })).toEqual({ pending: 2 });
    foreign.resolve();
    redirected.resolve();
  });

  it("limits background embeddings across chats and drops a queued embedding when stopped", async () => {
    const { pages, store, client } = setup();
    const other = store.open("chat-2");
    await Promise.all([pages.save(page("first")), other.save(page("queued"))]);
    const started = deferred<void>();
    const finish = deferred<never>();
    vi.mocked(client.embed).mockImplementationOnce(() => {
      started.resolve();
      return finish.promise;
    });

    const first = pages.embed("first", undefined, {
      url: "https://example.org/first",
      background: true,
    });
    await started.promise;
    const stop = new AbortController();
    const queued = other.embed("queued", stop.signal, {
      url: "https://example.org/queued",
      background: true,
    });
    await settle();
    expect(client.embed).toHaveBeenCalledTimes(1);
    stop.abort();
    await queued;
    expect(await other.get("queued")).toMatchObject({ state: "words-only" });
    finish.reject(new Error("Offline."));
    await first;
  });

  it("does not publish vectors if the signal aborts during the durable write", async () => {
    const { pages, fileSystem } = setup();
    const abort = new AbortController();
    await pages.save(page("aborted", { text: "first" }));
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to.startsWith(`${folder}/vectors/`)) abort.abort();
    });
    await pages.embed("aborted", abort.signal);
    expect(await pages.get("aborted")).toMatchObject({ state: "words-only", chunks: 0 });
    expect(fileSystem.filePaths().filter((path) => path.startsWith(`${folder}/vectors/`))).toEqual(
      [],
    );
  });

  it("rolls back when embedding is aborted during the commit journal unlink", async () => {
    const { pages, fileSystem, reopen } = setup();
    const original = page("aborted", { text: "still readable" });
    await pages.save(original);
    const abort = new AbortController();
    const unlink = fileSystem.removeReplaceable.bind(fileSystem);
    vi.spyOn(fileSystem, "removeReplaceable").mockImplementation(async (path) => {
      if (path.endsWith("/.pending/journal.json")) abort.abort();
      await unlink(path);
    });

    await pages.embed("aborted", abort.signal);
    const restored = reopen().open(chatId);
    expect(await restored.get("aborted")).toMatchObject({ state: "words-only", chunks: 0 });
    expect(await restored.text("aborted")).toBe(original.text);
    expect(fileSystem.filePaths().some((path) => path.startsWith(`${folder}/vectors/`))).toBe(
      false,
    );
  });

  it.each(["manifest.json", "binary shard"])(
    "leaves the page words-only if the vector file %s exceeds its read limit",
    async (file) => {
      const { pages, reopen, fileSystem, client } = setup();
      const original = page("oversized", { text: "still readable" });
      await pages.save(original);
      await pages.embed("oversized");
      const prefix = `${folder}/vectors/`;
      const target =
        file === "manifest.json"
          ? prefix + file
          : fileSystem
              .filePaths()
              .find((path) => path.startsWith(prefix) && path.endsWith(".bin"))!;
      expect(target).toBeDefined();
      const stat = fileSystem.stat.bind(fileSystem);
      const readText = vi.spyOn(fileSystem, "readText");
      const readBinary = vi.spyOn(fileSystem, "readBinary");
      vi.spyOn(fileSystem, "stat").mockImplementation(async (path) => {
        const previous = await stat(path);
        return path === target && previous
          ? { ...previous, size: file === "manifest.json" ? 64_001 : 50_000_001 }
          : previous;
      });
      vi.mocked(client.embed).mockRejectedValueOnce(new Error("Embedding unavailable"));

      const restored = reopen().open(chatId);
      await restored.embed("oversized");
      expect(readText).not.toHaveBeenCalledWith(target);
      expect(readBinary).not.toHaveBeenCalledWith(target);
      expect(await restored.get("oversized")).toMatchObject({ state: "words-only", chunks: 0 });
      expect(await restored.text("oversized")).toBe(original.text);
    },
  );

  it("limits total vector reads when several files fit their individual limits", async () => {
    const { pages, reopen, fileSystem, client } = setup();
    const original = page("large-index", { text: "still readable" });
    await pages.save(original);
    await pages.embed("large-index");
    const prefix = `${folder}/vectors/`;
    const vectorPath = fileSystem.filePaths().find((path) => path.endsWith(".vectors.bin"));
    const stat = fileSystem.stat.bind(fileSystem);
    vi.spyOn(fileSystem, "stat").mockImplementation(async (path) => {
      const previous = await stat(path);
      return previous && path.startsWith(prefix) && !path.endsWith("/manifest.json")
        ? { ...previous, size: 50_000_000 }
        : previous;
    });
    const read = vi.spyOn(fileSystem, "readBinary");
    vi.mocked(client.embed).mockRejectedValueOnce(new Error("Embedding unavailable"));

    const restored = reopen().open(chatId);
    await restored.embed("large-index");
    expect(vectorPath).toBeDefined();
    expect(read).not.toHaveBeenCalledWith(vectorPath);
    expect(await restored.get("large-index")).toMatchObject({ state: "words-only" });
    expect(await restored.text("large-index")).toBe(original.text);
  });

  it("keeps independent vectors for different evidence ids with the same URL", async () => {
    const { pages, chunks } = setup();
    const url = "https://example.org/shared";
    await pages.save(page("one", { url, text: "first" }));
    await pages.save(page("two", { url, text: "second" }));
    await pages.embed("one");
    await pages.embed("two");
    expect((await chunks()).map((chunk) => chunk.source.id).sort()).toEqual(["one", "two"]);
    await pages.remove("one");
    expect((await chunks()).map((chunk) => chunk.source.id)).toEqual(["two"]);
  });

  it("embeds every part of a long unbroken word at unique offsets", async () => {
    const { pages, chunks } = setup();
    const text = `a ${"0123456789".repeat(12)}`;
    await pages.save(page("long-word", { text }));
    await pages.embed("long-word");
    const indexed = (await chunks()).sort(
      (a, b) => Number(a.id.split("#")[1]) - Number(b.id.split("#")[1]),
    );
    expect(indexed.map((chunk) => chunk.text).join("")).toBe(text);
    expect(await pages.get("long-word")).toMatchObject({ chunks: indexed.length });
  });

  it("serializes vector writes for separate pages and joins a running embed for one id", async () => {
    const { pages, chunks, client } = setup();
    await Promise.all([
      pages.save(page("one", { text: "first" })),
      pages.save(page("two", { text: "second" })),
    ]);
    await Promise.all([pages.embed("one"), pages.embed("two"), pages.embed("one")]);
    expect((await chunks()).map((chunk) => chunk.id).sort()).toEqual(["one#0", "two#0"]);
    expect(client.embed).toHaveBeenCalledTimes(2);
  });

  it("sends no further batches once the web index is turned off", async () => {
    const { pages, settings, client, onWarning } = setup();
    await pages.save(page("long", { text: "One paragraph of the page.\n\n".repeat(3) }));
    const answer = deferred<{ model: string; embeddings: number[][] }>();
    vi.mocked(client.embed).mockReturnValueOnce(answer.promise);
    const job = pages.embed("long");
    await eventually(() => expect(client.embed).toHaveBeenCalled());

    settings.embedding = null;
    answer.resolve({ model: "model-a", embeddings: [[1, 0]] });
    await job;

    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("stores the page past the embedding cap without sending that tail to the provider", async () => {
    const { pages, settings, client } = setup({ maxPageChars: 200_010 });
    settings.embedding!.chunkSize = 200_000;
    const prefix = `a${"x".repeat(199_998)}z`;
    const original = page("long", { text: `${prefix}TAILBEYOND over the page limit` });
    expect(await pages.save(original)).toMatchObject({ chars: 200_010, truncated: true });
    await pages.embed("long");
    expect(vi.mocked(client.embed).mock.calls.flatMap(([request]) => request.input)).toEqual([
      `Title: Page\nURL: ${original.url}\n\n${prefix}`,
    ]);
    expect(await pages.text("long")).toBe(original.text.slice(0, 200_010));
  });
});

it("retains citation intent arriving before a page and lets explicit removal win", async () => {
  const { pages, reopen, capacity } = setup();
  capacity.maxBytes = 1;
  await pages.markCited(["pending"]);
  expect(await pages.save(page("pending"))).toMatchObject({ cited: true });
  await pages.markCited(["removed"]);
  await pages.remove("removed");
  const restored = reopen().open(chatId);
  expect(await restored.save(page("removed", { status: "found" }))).toBeUndefined();
  expect(await restored.get("removed")).toBeUndefined();
});

it("retries a temporarily unreadable manifest without clearing the prior page", async () => {
  const { pages, fileSystem, reopen, onWarning } = setup();
  const original = page("protected", { text: "The original text." });
  await pages.save(original);
  const restored = reopen().open(chatId);
  const manifest = fileSystem.filePaths().find((entry) => entry.endsWith("/pages.json"))!;
  const read = fileSystem.readBinary.bind(fileSystem);
  const unavailable = new Error("Sync briefly made the manifest unavailable.");
  let offline = true;
  vi.spyOn(fileSystem, "readBinary").mockImplementation((path) =>
    path === manifest && offline ? Promise.reject(unavailable) : read(path),
  );
  expect(await restored.list()).toEqual([]);
  expect(await restored.save(page("new"))).toBeUndefined();
  expect(onWarning).toHaveBeenCalledWith(unavailable);
  offline = false;
  expect(await restored.save(page("new"))).toBeDefined();
  expect(await restored.text("protected")).toBe(original.text);
});

it("keeps pre-digest metadata and refuses its text until a deliberate reread saves verified bytes", async () => {
  const { pages, fileSystem, reopen, client, capacity } = setup();
  const original = page("legacy", { text: "Original safe words." });
  await pages.save(original);
  await pages.embed("legacy");
  const manifest = fileSystem.filePaths().find((entry) => entry.endsWith("/pages.json"))!;
  const legacy = JSON.parse(await fileSystem.readText(manifest));
  delete legacy.pages[0].contentDigest;
  await fileSystem.writeText(manifest, JSON.stringify(legacy));
  const restored = reopen().open(chatId);
  expect(await restored.get("legacy")).toMatchObject({ evidenceId: "legacy" });
  expect(await restored.text("legacy")).toBeUndefined();
  const result = await restored.search("original", { limit: 1 });
  expect(result.hits).toEqual([]);
  expect(await fileSystem.exists(manifest)).toBe(true);

  capacity.maxPageChars = 5;
  const newPage = { ...original, status: "read" as const, text: "safe💥more" };
  expect(await restored.save(newPage)).toMatchObject({ truncated: true, chars: 5 });
  expect(await restored.text("legacy")).toBe("safe�");
  vi.mocked(client.embed).mockClear();
  await restored.embed("legacy");
  expect(client.embed).toHaveBeenCalledOnce();
});

it("reconciles durable citations before the first post-restart save and respects subsequent removals on reopen", async () => {
  let durable: Promise<readonly string[]> = Promise.resolve([]);
  const { pages, reopen, capacity } = setup({}, { loadCitations: () => durable });
  await pages.save(page("persisted"));
  const registry = deferred<readonly string[]>();
  durable = registry.promise;
  capacity.maxBytes = 1;

  const restarted = reopen().open(chatId);
  const incoming = restarted.save(page("not-yet-downloaded"));
  registry.resolve(["persisted", "not-yet-downloaded"]);
  expect(await incoming).toMatchObject({ cited: true });
  expect(await restarted.get("persisted")).toMatchObject({ cited: true });

  await restarted.remove("persisted");
  await restarted.clear();
  capacity.maxBytes = 2_000;
  const reopened = reopen().open(chatId);
  expect(await reopened.save(page("persisted"))).toBeUndefined();
  expect(await reopened.save(page("not-yet-downloaded"))).toBeUndefined();
  expect(await reopened.save(page("new-discovery"))).toMatchObject({ cited: false });
  expect(await reopened.save(page("persisted", { status: "read" }))).toMatchObject({
    status: "read",
    cited: true,
  });
});

it("rolls back a staged eviction when the answer cites its victim before commit", async () => {
  const { pages, fileSystem, capacity, reopen } = setup();
  const cited = page("citing", { text: "old source" });
  await pages.save(cited);
  capacity.maxBytes = (await pages.size()) + 30;
  const publishing = deferred<void>();
  const resume = deferred<void>();
  const rename = fileSystem.rename.bind(fileSystem);
  let intercept = true;
  vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
    if (intercept && to.endsWith("/.pending/journal.json")) {
      intercept = false;
      publishing.resolve();
      await resume.promise;
    }
    await rename(from, to);
  });

  const competing = pages.save(page("competing", { text: "new source" }));
  await publishing.promise;
  const marking = pages.markCited([cited.evidenceId]);
  resume.resolve();
  expect(await competing).toBeUndefined();
  await marking;

  const restored = reopen().open(chatId);
  expect(await restored.get(cited.evidenceId)).toMatchObject({ cited: true });
  expect(await restored.text(cited.evidenceId)).toBe(cited.text);
});

it("serves an index written with keyword files and drops them on its next write", async () => {
  const { pages, reopen, fileSystem, client, chunks, onWarning } = setup();
  await pages.save(page("old", { text: "Fiscal policy" }));
  await pages.embed("old");
  const keywords = () => fileSystem.filePaths().filter((path) => path.includes("/keywords/"));
  expect(keywords()).toEqual([]);
  const legacy = new FileVectorIndexStore({
    fileSystem,
    folder: `${folder}/vectors`,
    profileId: "chat-web",
    shardCount: 4,
  });
  await legacy.initialize({ embeddingModel: "s/model-a", embeddingDimensions: 2 });
  const stored = await chunks();
  await legacy.upsert(
    stored.map((chunk) => ({ ...chunk, embedding: [1, 0], embeddingModel: "s/model-a" })),
  );
  expect(keywords()).not.toEqual([]);
  vi.mocked(client.embed).mockClear();

  const restored = reopen().open(chatId);
  expect(await restored.search("economy", { limit: 1 })).toMatchObject({
    matches: "meaning-and-words",
  });
  expect(onWarning.mock.calls).toEqual([]);
  expect(client.embed).toHaveBeenCalledTimes(1);

  await restored.save(page("next", { text: "Tax revenue" }));
  await restored.embed("next");
  expect(keywords()).toEqual([]);
  const keywordFolder = `${folder}/vectors/keywords`;
  expect(await fileSystem.exists(keywordFolder)).toBe(false);

  await fileSystem.writeText(`${keywordFolder}/00.terms.jsonl`, "");
  await restored.remove("old");
  expect(await fileSystem.exists(keywordFolder)).toBe(false);
});

describe("chat web page records", () => {
  it("declines a failure record that does not fit instead of evicting a page, unless cited", async () => {
    const failure = (id: string) => ({ ...page(id), error: "fetch failed" });
    const roomy = setup();
    await roomy.pages.save(page("kept"));
    const { pages } = setup({ maxBytes: (await roomy.pages.size()) + 1 });
    await roomy.pages.recordFailure(failure("declined"));
    expect(await roomy.pages.get("declined")).toMatchObject({ state: "failed" });

    await pages.save(page("kept"));
    await pages.recordFailure(failure("declined"));
    await pages.markCited(["cited"]);
    await pages.recordFailure(failure("cited"));

    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual(["kept", "cited"]);
  });

  it("lets a load restore a removed page and replace a read copy without marking it read", async () => {
    const { pages } = setup({}, { loadCitations: async () => ["kept"] });
    const load = (version: string) =>
      pages.save(page("kept", { version, text: version }), undefined, { deliberate: true });
    await pages.save(page("kept", { status: "read" }));

    expect(await load("second")).toMatchObject({ version: "second", status: "read" });
    await pages.remove("kept");
    const restored = (await load("third"))!;
    expect(restored).toMatchObject({ status: "found", cited: true });
    await pages.markUsed("kept");
    const used = (await pages.get("kept"))!;
    expect(used.status).toBe("found");
    expect(used.usedAt > restored.usedAt).toBe(true);
  });
});
