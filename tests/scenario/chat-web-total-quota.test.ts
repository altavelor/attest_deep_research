import { describe, expect, it, vi } from "vitest";

import { linkChatWebPageRead } from "@adapters/chat-web";
import { chatId, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";

const root = ".attest/chat-index";
const text = (length: number) => ({ text: "x".repeat(length) });

async function ids(pages: { list(): Promise<{ evidenceId: string }[]> }): Promise<string[]> {
  return (await pages.list()).map((record) => record.evidenceId).sort();
}

describe("total size limit over the chat indexes", () => {
  it("counts a copied index and evicts uncited pages from another chat", async () => {
    const { store, pages, capacity, onWarning } = setup();
    const other = store.open("other");
    await pages.save(page("source", text(1000)));
    await other.save(page("uncited", text(3000)));
    const before = await store.totalSize();
    capacity.totalBytes = before + 900;

    const copy = await store.copy(chatId, "fork", { deferQuota: true });
    expect(await store.totalSize()).toBe(before);

    expect(await ids(other)).toEqual(["uncited"]);
    await store.open("writer").save(page("new", text(10)), undefined, { cited: true });
    expect(await ids(other)).toEqual(["uncited"]);
    await copy.enforceQuota!();
    expect(await ids(other)).toEqual([]);
    expect(await ids(pages)).toEqual(["source"]);
    expect(await ids(store.open("fork"))).toEqual(["source"]);
    expect(await store.totalSize()).toBeLessThanOrEqual(capacity.totalBytes);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("can evict the source when it is the only chat with reclaimable pages", async () => {
    const { store, pages, capacity } = setup();
    await pages.save(page("source", text(1000)));
    capacity.totalBytes = (await store.totalSize()) + 40;

    await store.copy(chatId, "fork");

    expect(await ids(pages)).toEqual([]);
    expect(await ids(store.open("fork"))).toEqual(["source"]);
    expect(await store.totalSize()).toBeLessThanOrEqual(capacity.totalBytes);
  });

  it("accounts for a copy that completes during an earlier write's quota scan", async () => {
    const { store, pages, fileSystem, capacity } = setup();
    await store.open("first").save(page("first-page", text(1600)));
    const second = store.open("second");
    await second.save(page("second-page", text(4000)));
    await pages.save(page("source", text(2800)), undefined, { cited: true });
    capacity.totalBytes = await store.totalSize();
    const scanning = deferred<void>();
    const finishScan = deferred<void>();
    const list = fileSystem.list.bind(fileSystem);
    let paused = false;
    vi.spyOn(fileSystem, "list").mockImplementation(async (path) => {
      const entries = await list(path);
      if (path === root && !paused) {
        paused = true;
        scanning.resolve();
        await finishScan.promise;
      }
      return entries;
    });
    const published = deferred<void>();
    const write = fileSystem.writeBinary.bind(fileSystem);
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      await write(path, bytes);
      if (path === `${root}/fork/pages.json`) published.resolve();
    });

    const writing = store.open("writer").save(page("writer-page", text(500)));
    await scanning.promise;
    const copying = store.copy(chatId, "fork");
    await published.promise;
    await settle(2);
    finishScan.resolve();
    await Promise.all([copying, writing]);

    expect(await ids(second)).toEqual([]);
    expect(await store.totalSize()).toBeLessThanOrEqual(capacity.totalBytes);
  });

  it("keeps an in-flight copy out of eviction while another chat writes", async () => {
    const { store, pages, fileSystem, capacity } = setup();
    await pages.save(page("source", text(1000)));
    const download = deferred<void>();
    pages.track("downloading", download.promise);
    capacity.totalBytes = await store.totalSize();
    const targetManifest = `${root}/fork/pages.json`;
    const published = deferred<void>();
    const finishCopy = deferred<void>();
    const write = fileSystem.writeBinary.bind(fileSystem);
    vi.spyOn(fileSystem, "writeBinary").mockImplementation(async (path, bytes) => {
      await write(path, bytes);
      if (path === targetManifest) {
        published.resolve();
        await finishCopy.promise;
      }
    });
    const read = vi.spyOn(fileSystem, "readBinary");

    const copying = store.copy(chatId, "fork");
    await published.promise;
    const quotaScan = deferred<void>();
    const list = fileSystem.list.bind(fileSystem);
    vi.spyOn(fileSystem, "list").mockImplementation(async (path) => {
      const entries = await list(path);
      if (path === root) quotaScan.resolve();
      return entries;
    });
    const writing = store.open("writer").save(page("new", text(1000)));
    await quotaScan.promise;

    finishCopy.resolve();
    await Promise.all([copying, writing]);
    download.resolve();

    expect(read).not.toHaveBeenCalledWith(targetManifest);
    expect(await ids(store.open("fork"))).toEqual(["source"]);
  });

  it("settles a copy's quota before deleting its destination", async () => {
    const { store, pages, fileSystem, capacity } = setup();
    const other = store.open("other");
    await other.save(page("other", text(3000)));
    await pages.save(page("source", text(1000)), undefined, { cited: true });
    capacity.totalBytes = await store.totalSize();
    const scanning = deferred<void>();
    const finishScan = deferred<void>();
    const list = fileSystem.list.bind(fileSystem);
    vi.spyOn(fileSystem, "list").mockImplementation(async (path) => {
      if (path === root) {
        scanning.resolve();
        await finishScan.promise;
      }
      return list(path);
    });

    const copying = store.copy(chatId, "fork");
    await scanning.promise;
    const deleting = store.delete("fork");
    await settle(2);
    const copyPresentDuringScan = await fileSystem.exists(`${root}/fork`);
    finishScan.resolve();
    await Promise.all([copying, deleting]);

    expect(copyPresentDuringScan).toBe(true);
    expect(await fileSystem.exists(`${root}/fork`)).toBe(false);
  });

  it("takes uncited pages from the least recently used chat, found before read, until it fits", async () => {
    const { store, capacity, fileSystem, onWarning } = setup();
    const recent = store.open("recent");
    const stale = store.open("stale");
    const writer = store.open("writer");
    const list = vi.spyOn(fileSystem, "list");
    await recent.save(page("recent-page", text(3000)));
    await stale.save(page("read", { ...text(3000), status: "read" }));
    await stale.save(page("found", text(3000)));
    await stale.save(page("cited", text(3000)), undefined, { cited: true });
    await recent.markRead("recent-page");
    expect(list.mock.calls.filter(([path]) => path === root)).toHaveLength(1);
    capacity.totalBytes = await store.totalSize();

    await writer.save(page("first", text(500)));
    expect(await ids(stale)).toEqual(["cited", "read"]);
    expect(await ids(recent)).toEqual(["recent-page"]);

    await writer.save(page("second", text(6000)));
    expect(await ids(stale)).toEqual(["cited"]);
    expect(await ids(recent)).toEqual([]);
    expect(await ids(writer)).toEqual(["first", "second"]);
    expect(await store.totalSize()).toBeLessThanOrEqual(capacity.totalBytes);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("leaves chats that are reading, downloading or embedding and keeps the write with one warning", async () => {
    const { store, capacity, client, onWarning } = setup();
    const downloading = store.open("downloading");
    const reading = store.open("reading");
    const embedding = store.open("embedding");
    const writer = store.open("writer");
    for (const [chat, id] of [
      [downloading, "a"],
      [reading, "b"],
      [embedding, "c"],
    ] as const) {
      await chat.save(page(id, text(1000)));
    }
    downloading.track("next", deferred<void>().promise);
    const read = linkChatWebPageRead(reading, "b");
    const answer = deferred<{ model: string; embeddings: number[][] }>();
    vi.mocked(client.embed).mockReturnValueOnce(answer.promise);
    const job = embedding.embed("c");
    await settle(3);
    capacity.totalBytes = 1;

    await writer.save(page("first"));
    await writer.save(page("second"));
    expect(await ids(downloading)).toEqual(["a"]);
    expect(await ids(reading)).toEqual(["b"]);
    expect(await ids(embedding)).toEqual(["c"]);
    expect(await ids(writer)).toEqual(["first", "second"]);
    expect(onWarning.mock.calls.map(([error]) => (error as Error).message)).toEqual([
      "The chat web indexes exceed the total size limit; only protected pages remain.",
    ]);

    read.dispose();
    await writer.save(page("third"));
    expect(await ids(reading)).toEqual([]);
    expect(await ids(downloading)).toEqual(["a"]);
    answer.resolve({ model: "model-a", embeddings: [[1, 0]] });
    await job;
  });

  it("removes nothing from a chat whose citations cannot be loaded and goes on to the next", async () => {
    const unreadable = new Error("The saved chat cannot be read.");
    let broken = false;
    const { store, capacity, onWarning } = setup(
      {},
      {
        loadCitations: async (chatId) => {
          if (broken && chatId === "broken") throw unreadable;
          return [];
        },
      },
    );
    await store.open("broken").save(page("a", text(1000)));
    await store.open("other").save(page("b", text(1000)));
    broken = true;
    capacity.totalBytes = await store.totalSize();

    await store.open("writer").save(page("first"));

    expect(await ids(store.open("broken"))).toEqual(["a"]);
    expect(await ids(store.open("other"))).toEqual([]);
    expect(onWarning).toHaveBeenCalledWith(unreadable);
  });

  it("discards nothing from a chat whose manifest turns invalid before its eviction", async () => {
    const { store, capacity, fileSystem } = setup();
    const other = store.open("other");
    await other.save(page("uncited", text(1000)));
    await other.save(page("cited", text(1000)), undefined, { cited: true });
    const files = () => fileSystem.filePaths().filter((path) => path.startsWith(`${root}/other/`));
    const stored = files();
    const read = fileSystem.readBinary.bind(fileSystem);
    let reads = 0;
    vi.spyOn(fileSystem, "readBinary").mockImplementation(async (path) => {
      const bytes = await read(path);
      if (path !== `${root}/other/pages.json` || reads++ === 0) return bytes;
      const newer = new TextDecoder().decode(bytes).replace('Version":1', 'Version":2');
      return new TextEncoder().encode(newer);
    });
    capacity.totalBytes = 1;

    await store.open("writer").save(page("first"));

    expect(reads).toBeGreaterThan(1);
    expect(files()).toEqual(stored);
  });

  it("evicts nothing for a chat folder removed outside the store", async () => {
    const { store, capacity, fileSystem } = setup();
    await store.open("removed").save(page("a", text(3000)));
    await store.open("kept").save(page("b", text(1000)));
    capacity.totalBytes = await store.totalSize();

    await fileSystem.removeFolder(`${root}/removed`, { recursive: true });
    expect(await store.totalSize()).toBeLessThan(capacity.totalBytes - 3000);
    await store.open("writer").save(page("first", text(500)));

    expect(await ids(store.open("kept"))).toEqual(["b"]);
  });

  it("neither measures nor touches loose files, unsafe folders or staged copies", async () => {
    const { store, capacity, fileSystem, onWarning } = setup();
    await store.open("kept").save(page("a", text(1000)));
    const size = await store.totalSize();
    const strays = ["stray", "chat (conflicted copy)/pages/0.txt"].map((path) => `${root}/${path}`);
    for (const path of [...strays, `${root}/kept/.pending/0.bak`]) {
      await fileSystem.writeText(path, "x".repeat(5000));
    }
    expect(await store.totalSize()).toBe(size);
    capacity.totalBytes = 1;

    await store.open("writer").save(page("first"));

    for (const path of strays) expect(await fileSystem.readText(path)).toHaveLength(5000);
    expect(await ids(store.open("kept"))).toEqual([]);
    expect(onWarning.mock.calls).toHaveLength(1);
  });
});
