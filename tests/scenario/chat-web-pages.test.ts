import { describe, expect, it, vi } from "vitest";

import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";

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
    await pages.embed("old-a");

    expect(await pages.get("old-b")).toMatchObject({ state: "words-only", chunks: 0 });
    expect(await pages.text("old-b")).toBe(page("old-b").text);
    expect(new Set((await chunks("model-b")).map((chunk) => chunk.source.id))).toEqual(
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
