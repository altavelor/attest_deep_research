import { describe, expect, it, vi } from "vitest";

import { FileChatWebPagesStore, type ChatWebEmbedding } from "@adapters/chat-web";
import { FileVectorIndexStore } from "@adapters/indexing";
import type { ChatWebPageInput } from "@core/chat/chatWebPage";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { deferred } from "../support/subAgentSessions";
import { runPastDeadline } from "../support/timers";

const root = ".attest/chat-index";
const chatId = "chat-1";
const folder = `${root}/${chatId}`;

function page(evidenceId: string, overrides: Partial<ChatWebPageInput> = {}): ChatWebPageInput {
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

function setup(limits: { maxPageChars?: number; maxBytes?: number } = {}) {
  const fileSystem = new MemoryFileSystem();
  const onWarning = vi.fn();
  const client: ChatWebEmbedding["client"] = {
    listModels: async () => [],
    embed: vi.fn(async ({ model, input }) => ({ model, embeddings: input.map(() => [1, 0]) })),
  };
  const settings: { embedding: ChatWebEmbedding | null } = {
    embedding: { client, model: "model-a", chunkSize: 26, chunkOverlap: 0, batchSize: 1 },
  };
  let time = Date.UTC(2026, 0, 1);
  const reopen = () =>
    new FileChatWebPagesStore({
      fileSystem,
      root,
      limits: { maxPageChars: 4_000_000, maxBytes: 50_000_000, ...limits },
      embedding: () => settings.embedding,
      now: () => new Date(time++),
      onWarning,
    });
  const store = reopen();
  const chunks = async (model = "model-a") => {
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
    onWarning,
  };
}

describe("chat web pages", () => {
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

  it("evicts oldest found pages before read pages, keeping the written and cited pages", async () => {
    const { pages } = setup({ maxBytes: 2500 });
    for (const [id, status] of [
      ["old-read", "read"],
      ["old-found", "found"],
      ["cited", "found"],
      ["new-found", "found"],
    ] as const) {
      await pages.save(page(id, { status, text: "x".repeat(200) }));
      if (id === "cited") await pages.markCited([id]);
    }
    await pages.save(page("next", { text: "y".repeat(400) }));
    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual([
      "old-read",
      "cited",
      "new-found",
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

  it("leaves words available after an interrupted vector commit and rebuilds on retry", async () => {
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
    expect(await pages.get("stable")).toMatchObject({ state: "words-only" });
    expect((await chunks()).map((chunk) => chunk.source.id)).toEqual(["interrupted"]);
  });

  it("stores the page past the embedding cap without sending that tail to the provider", async () => {
    const { pages, settings, client } = setup({ maxPageChars: 200_010 });
    settings.embedding!.chunkSize = 200_000;
    const original = page("long", { text: `${"x".repeat(200_000)}TAILBEYOND over the page limit` });
    expect(await pages.save(original)).toMatchObject({ chars: 200_010, truncated: true });
    await pages.embed("long");
    expect(
      vi
        .mocked(client.embed)
        .mock.calls.flatMap(([request]) => request.input)
        .join(""),
    ).not.toContain("TAILBEYOND");
    expect(await pages.text("long")).toBe(original.text.slice(0, 200_010));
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
