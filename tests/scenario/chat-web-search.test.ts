import { describe, expect, it, vi } from "vitest";

import { eventually, settle } from "../support/async";
import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";

describe("chat web search", () => {
  it("ranks by meaning without shared words in a reopened chat", async () => {
    const { pages, client, reopen } = setup();
    vi.mocked(client.embed).mockImplementation(async ({ model, input }) => ({
      model,
      embeddings: input.map((value) => (value.includes("ocean") ? [0, 1] : [1, 0])),
    }));
    await pages.save(page("unrelated", { text: "Deep ocean currents" }));
    await pages.save(page("related", { text: "Economic growth" }));
    await pages.embed("unrelated");
    await pages.embed("related");
    const restored = reopen().open(chatId);
    expect(await restored.search("рост экономики", { limit: 1 })).toMatchObject({
      matches: "meaning-and-words",
      hits: [{ evidenceId: "related", text: "Economic growth", offset: 0 }],
    });
  });

  it("reloads vectors within a fresh read budget after a late read failure", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    await pages.save(page("retry", { text: "Fiscal policy" }));
    await pages.embed("retry");
    const folderPath = `${folder}/vectors`;
    const originalStat = fileSystem.stat.bind(fileSystem);
    const originalRead = fileSystem.readBinary.bind(fileSystem);
    const lastPath = fileSystem
      .filePaths()
      .filter((path) => path.endsWith(".vectors.bin"))
      .at(-1)!;
    const vectorPath = fileSystem.filePaths().find((path) => path.endsWith(".vectors.bin"))!;
    let interrupted = false;
    vi.spyOn(fileSystem, "stat").mockImplementation(async (path) => {
      const stat = await originalStat(path);
      return stat && (path === vectorPath || path === `${folderPath}/sources.jsonl`)
        ? { ...stat, size: 49_000_000 }
        : stat;
    });
    const read = vi.spyOn(fileSystem, "readBinary").mockImplementation(async (path) => {
      if (path === lastPath && !interrupted) {
        interrupted = true;
        throw new Error("Temporarily unavailable shard");
      }
      return originalRead(path);
    });
    vi.spyOn(fileSystem, "list").mockImplementationOnce(async (path) => {
      expect(path).toBe(folderPath);
      throw new Error("Temporarily unavailable vectors directory");
    });

    const restored = reopen().open(chatId);
    expect(await restored.search("fiscal", { limit: 1 })).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "retry" }],
    });
    expect(onWarning).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Temporarily unavailable vectors directory" }),
    );
    expect(await restored.search("economic program", { limit: 1 })).toMatchObject({
      matches: "meaning-and-words",
      hits: [{ evidenceId: "retry" }],
    });
    expect(read.mock.calls.filter(([path]) => path === vectorPath)).toHaveLength(2);
  });

  it("applies the chosen evidence IDs before limiting either ranking", async () => {
    const { pages, client, settings } = setup();
    vi.mocked(client.embed).mockImplementation(async ({ model, input }) => ({
      model,
      embeddings: input.map((value) => (value.includes("rare") ? [0, 1] : [1, 0])),
    }));
    for (const id of ["a", "b", "c", "d", "e", "chosen#part"]) {
      await pages.save(page(id, { text: id === "chosen#part" ? "rare finance" : "finance" }));
      await pages.embed(id);
    }
    const options = { evidenceIds: ["chosen#part"], limit: 1 };
    expect(await pages.search("finance", options)).toMatchObject({
      matches: "meaning-and-words",
      hits: [{ evidenceId: "chosen#part", offset: 0, text: "rare finance" }],
    });
    settings.embedding = null;
    expect(await pages.search("finance", options)).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "chosen#part", offset: 0, text: "rare finance" }],
    });
  });

  it("enforces both the requested and final host before limiting either ranking", async () => {
    const { pages, client, settings } = setup();
    vi.mocked(client.embed).mockImplementation(async ({ model, input }) => ({
      model,
      embeddings: input.map((value) => (value.includes("receipts") ? [0, 1] : [1, 0])),
    }));
    await pages.save(
      page("allowed", {
        url: "https://docs.example.org/page",
        finalUrl: "https://data.example.org/page",
        text: "Annual revenue receipts",
      }),
    );
    for (const id of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      const allowed = `https://docs.example.org/${id}`;
      const denied = `https://notexample.org/${id}`;
      await pages.save(
        page(id, {
          url: id < "e" ? allowed : denied,
          finalUrl: id < "e" ? denied : allowed,
          text: "Revenue",
        }),
      );
      await pages.embed(id);
    }
    await pages.embed("allowed");

    const options = { limit: 1, hosts: ["example.org"] };
    expect(await pages.search("forecast", options)).toMatchObject({
      matches: "meaning-and-words",
      hits: [{ evidenceId: "allowed" }],
    });
    settings.embedding = null;
    expect(await pages.search("revenue", options)).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "allowed" }],
    });
  });

  it("reports query embedding failure and finds the same indexed page by words", async () => {
    const { pages, client, onWarning } = setup();
    await pages.save(page("article", { text: "Fiscal policy" }));
    await pages.embed("article");
    vi.mocked(client.embed).mockRejectedValueOnce(new Error("Embedding unavailable"));

    expect(await pages.search("fiscal", { limit: 1 })).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "article", text: "Fiscal policy" }],
    });
    expect(onWarning).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Embedding unavailable" }),
    );
  });

  it("finds a whole word past the embedding cap with no configured embedding profile", async () => {
    const { pages, settings } = setup();
    settings.embedding = null;
    const text = `${"x ".repeat(99_998)}crossboundary tailbeacon`;
    await pages.save(page("long", { text }));

    const result = await pages.search("tailbeacon", { limit: 1, hosts: [] });
    expect(result.matches).toBe("words");
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0].evidenceId).toBe("long");
    expect(result.hits[0].text).toContain("tailbeacon");
    expect(text.slice(result.hits[0].offset)).toBe(result.hits[0].text);
    expect(await pages.search("sboundary", { limit: 1 })).toEqual({ matches: "words", hits: [] });
    expect((await pages.search("crossboundary", { limit: 1 })).hits[0].text).toContain(
      "crossboundary",
    );
  });

  it("matches an entire oversized token while keeping its returned passage within the chunk size", async () => {
    const { pages, client, settings } = setup();
    const chunkSize = settings.embedding!.chunkSize;
    const token = "x".repeat(chunkSize * 20);
    await pages.save(page("long-token", { text: token }));
    vi.mocked(client.embed).mockRejectedValue(new Error("Embedding unavailable"));

    expect(await pages.search(token, { limit: 1 })).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "long-token", offset: 0, text: token.slice(0, chunkSize) }],
    });
    expect(await pages.search(token.slice(0, chunkSize), { limit: 1 })).toEqual({
      matches: "words",
      hits: [],
    });
  });

  it("shifts the fused passage and its offset to include a matching word across a chunk boundary", async () => {
    const { pages, settings } = setup();
    const text = "Fiscal policy frames stockmarket updates.";
    const chunkSize = settings.embedding!.chunkSize;
    const expectedOffset = text.indexOf("stockmarket") + "stockmarket".length - chunkSize;
    await pages.save(page("market", { text }));
    await pages.embed("market");

    const result = await pages.search("stockmarket", { limit: 3 });
    expect(result.matches).toBe("meaning-and-words");
    expect(result.hits).toHaveLength(2);
    expect(result.hits[0]).toMatchObject({
      evidenceId: "market",
      offset: expectedOffset,
      text: text.slice(expectedOffset, expectedOffset + chunkSize),
    });
    expect((await pages.search("fiscal", { limit: 1 })).hits[0]).toMatchObject({
      offset: 0,
      text: text.slice(0, chunkSize),
    });
  });

  it("drops a removed page from both rankings after warming the keyword cache", async () => {
    const { pages } = setup();
    await pages.save(page("deleted", { text: "Revenue policy" }));
    await pages.embed("deleted");
    expect((await pages.search("revenue", { limit: 2 })).hits).toHaveLength(1);
    await pages.remove("deleted");

    expect(await pages.search("revenue", { limit: 2 })).toEqual({ matches: "words", hits: [] });
  });

  it("starts an asynchronous re-embed once per page after a model change", async () => {
    const { pages, client, settings } = setup();
    await pages.save(page("outdated", { text: "Revenue policy" }));
    await pages.embed("outdated");
    settings.embedding!.model = "next-model";
    settings.embedding!.key = "s/next-model";
    const firstAttempt = deferred<never>();
    vi.mocked(client.embed).mockClear();
    vi.mocked(client.embed).mockImplementationOnce(() => firstAttempt.promise);

    expect(await pages.search("revenue", { limit: 1 })).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "outdated" }],
    });
    expect(await pages.get("outdated")).toMatchObject({ state: "words-only" });
    await eventually(() => expect(client.embed).toHaveBeenCalledTimes(1));
    firstAttempt.reject(new Error("Embedding unavailable"));
    await eventually(async () =>
      expect(await pages.settle({ timeoutMs: 0 })).toEqual({ pending: 0 }),
    );

    expect((await pages.search("revenue", { limit: 1 })).matches).toBe("words");
    expect(client.embed).toHaveBeenCalledTimes(1);
  });

  it("runs at most one automatic repair embedding in the background", async () => {
    const { pages, client } = setup();
    await pages.save(page("first", { text: "Revenue guidelines." }));
    await pages.save(page("second", { text: "Revenue policy." }));
    const first = deferred<never>();
    vi.mocked(client.embed).mockImplementationOnce(() => first.promise);

    expect((await pages.search("revenue", { limit: 2 })).hits).toHaveLength(2);
    await settle();
    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(await pages.settle({ timeoutMs: 0 })).toEqual({ pending: 2 });

    first.reject(new Error("Embedding unavailable"));
    await pages.settle({ timeoutMs: 1_000 });
    expect(client.embed).toHaveBeenCalledTimes(2);
    expect(await pages.get("second")).toMatchObject({ state: "indexed" });
  });

  it("starts a repair for the new model while the previous model is still embedding the page", async () => {
    const { pages, client, settings } = setup();
    await pages.save(page("switch", { text: "Revenue policy" }));
    const started = deferred<void>();
    const previous = deferred<{ model: string; embeddings: number[][] }>();
    vi.mocked(client.embed).mockImplementationOnce(() => {
      started.resolve();
      return previous.promise;
    });
    const oldJob = pages.embed("switch");
    await started.promise;
    settings.embedding!.model = "next-model";
    settings.embedding!.key = "s/next-model";

    expect(await pages.search("revenue", { limit: 1 })).toMatchObject({
      matches: "words",
      hits: [{ evidenceId: "switch" }],
    });
    await eventually(() =>
      expect(client.embed).toHaveBeenCalledWith(expect.objectContaining({ model: "next-model" })),
    );
    previous.resolve({ model: "model-a", embeddings: [[0, 1]] });
    await oldJob;
    await eventually(async () =>
      expect(await pages.get("switch")).toMatchObject({ state: "indexed" }),
    );
    expect(await pages.search("finances", { limit: 1 })).toMatchObject({
      matches: "meaning-and-words",
      hits: [{ evidenceId: "switch" }],
    });
  });
});

it("heals dimensions changed under the same model name while keeping word matches", async () => {
  const { pages, client } = setup();
  await pages.save(page("dimensions", { text: "Revenue policy" }));
  await pages.embed("dimensions");
  vi.mocked(client.embed).mockImplementation(async ({ model, input }) => ({
    model,
    embeddings: input.map(() => [1, 0, 0]),
  }));

  expect(await pages.search("revenue", { limit: 1 })).toMatchObject({
    matches: "words",
    hits: [{ evidenceId: "dimensions" }],
  });
  await pages.settle({ timeoutMs: 1_000 });
  expect(await pages.search("economic rules", { limit: 1 })).toMatchObject({
    matches: "meaning-and-words",
    hits: [{ evidenceId: "dimensions" }],
  });
});

it("sends only scoped pages to automatic embedding repair", async () => {
  const { pages, client } = setup();
  for (const [id, url, finalUrl, text] of [
    ["allowed", "https://docs.example.org/", "https://files.example.org/", "revenue allowed"],
    ["requested", "https://other.org/", "https://files.example.org/", "revenue requested"],
    ["final", "https://docs.example.org/", "https://other.org/", "revenue final"],
    ["unselected", "https://docs.example.org/", "https://files.example.org/", "revenue unselected"],
  ]) {
    await pages.save(page(id, { text, url, finalUrl }));
  }

  expect(
    await pages.search("revenue", {
      limit: 1,
      hosts: ["example.org"],
      evidenceIds: ["allowed", "requested", "final"],
    }),
  ).toMatchObject({ hits: [{ evidenceId: "allowed" }] });
  await pages.settle({ timeoutMs: 1_000 });
  const sent = vi.mocked(client.embed).mock.calls.flatMap(([request]) => request.input);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("revenue allowed");
});

it("withholds same-sized synced text from warmed word and vector searches until it matches its record", async () => {
  const { pages, fileSystem } = setup();
  const original = page("verified", { text: "Fiscal policy" });
  await pages.save(original);
  await pages.embed("verified");
  const scope = { limit: 1, hosts: ["example.org"] };
  expect((await pages.search("fiscal", scope)).hits).toHaveLength(1);
  const path = fileSystem.filePaths().find((entry) => entry.endsWith(".txt"))!;
  await fileSystem.writeText(path, "Secret policy");
  const otherVersion = await pages.search("policy", scope);
  expect(otherVersion.hits).toEqual([]);
  expect(await pages.text("verified")).toBeUndefined();
  await fileSystem.writeText(path, original.text);
  expect(await pages.search("fiscal", scope)).toMatchObject({
    hits: [{ evidenceId: "verified", text: original.text }],
  });
});

it("reloads an inactive chat's vectors while retaining its handle and active download ownership", async () => {
  const { store, pages, fileSystem } = setup({}, { retainedChatCaches: 1 });
  await pages.save(page("a", { text: "Revenue collection" }));
  await pages.embed("a");
  const pending = deferred<void>();
  pages.track("active", pending.promise);
  const other = store.open("another-chat");
  await other.save(page("b", { text: "Market value" }));
  await other.embed("b");
  expect((await other.search("markets", { limit: 1 })).hits).toHaveLength(1);

  const load = vi.spyOn(fileSystem, "readBinary");
  const stillOpen = store.open(chatId);
  expect(stillOpen).toBe(pages);
  expect(stillOpen.pending("active")).toBe(pending.promise);
  expect(await stillOpen.search("forecast", { limit: 1 })).toMatchObject({
    matches: "meaning-and-words",
    hits: [{ evidenceId: "a" }],
  });
  expect(
    load.mock.calls.some(
      ([path]) => path.startsWith(folder + "/vectors/") && path.endsWith(".vectors.bin"),
    ),
  ).toBe(true);
  pending.resolve();
});

it("repeats a repair that the previous search cancelled", async () => {
  const { pages, client } = setup();
  await pages.save(page("interrupted"));
  const stopped = new AbortController();
  vi.mocked(client.embed).mockImplementationOnce(async () => {
    stopped.abort();
    throw new DOMException("Aborted", "AbortError");
  });
  await pages.search("paragraph", { limit: 1, signal: stopped.signal });
  await pages.settle({ timeoutMs: 1_000 });
  expect((await pages.get("interrupted"))?.state).toBe("words-only");

  await pages.search("paragraph", { limit: 1 });
  await pages.settle({ timeoutMs: 1_000 });
  expect((await pages.get("interrupted"))?.state).toBe("indexed");
});
