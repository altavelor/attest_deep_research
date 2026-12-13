import { describe, expect, it, vi } from "vitest";

import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";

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
