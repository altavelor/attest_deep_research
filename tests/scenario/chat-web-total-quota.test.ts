import { describe, expect, it, vi } from "vitest";

import { linkChatWebPageRead } from "@adapters/chat-web";
import { page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";

const text = (length: number) => ({ text: "x".repeat(length) });

async function ids(pages: { list(): Promise<{ evidenceId: string }[]> }): Promise<string[]> {
  return (await pages.list()).map((record) => record.evidenceId).sort();
}

describe("total size limit over the chat indexes", () => {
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
    capacity.totalBytes = await store.totalSize();

    await writer.save(page("first", text(500)));
    expect(await ids(stale)).toEqual(["cited", "read"]);
    expect(await ids(recent)).toEqual(["recent-page"]);

    await writer.save(page("second", text(6000)));
    expect(await ids(stale)).toEqual(["cited"]);
    expect(await ids(recent)).toEqual([]);
    expect(await ids(writer)).toEqual(["first", "second"]);
    expect(await store.totalSize()).toBeLessThanOrEqual(capacity.totalBytes);
    expect(list.mock.calls.filter(([path]) => path === ".attest/chat-index")).toHaveLength(1);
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

  it("stops counting the pages of a cleared or deleted chat", async () => {
    const { store, reopen } = setup();
    await store.open("cleared").save(page("a", text(1000)));
    await store.open("deleted").save(page("b", text(1000)));
    expect(await store.totalSize()).toBeGreaterThan(2000);

    await store.open("cleared").clear();
    await store.delete("deleted");

    expect(await store.totalSize()).toBe(await reopen().totalSize());
    expect(await store.totalSize()).toBeLessThan(200);
  });
});
