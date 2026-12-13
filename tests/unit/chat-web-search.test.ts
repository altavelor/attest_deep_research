import { describe, expect, it, vi } from "vitest";

import { eventually } from "../support/async";
import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";

describe("chat web search", () => {
  it("ranks by meaning without shared words and resets the vector read budget for each search", async () => {
    const { pages, client, reopen, fileSystem } = setup();
    vi.mocked(client.embed).mockImplementation(async ({ model, input }) => ({
      model,
      embeddings: input.map((value) => (value.includes("ocean") ? [0, 1] : [1, 0])),
    }));
    await pages.save(page("unrelated", { text: "Deep ocean currents" }));
    await pages.save(page("related", { text: "Economic growth" }));
    await pages.embed("unrelated");
    await pages.embed("related");
    const vectorPaths = fileSystem
      .filePaths()
      .filter((path) => path.startsWith(`${folder}/vectors/`));
    const originalStat = fileSystem.stat.bind(fileSystem);
    const binaryReads = vi.spyOn(fileSystem, "readBinary");
    vi.spyOn(fileSystem, "stat").mockImplementation(async (path) => {
      const stat = await originalStat(path);
      return stat && path.endsWith(".vectors.bin") ? { ...stat, size: 45_000_000 } : stat;
    });
    const restored = reopen().open(chatId);
    for (const query of ["рост экономики", "прогноз ВВП"]) {
      const result = await restored.search(query, { limit: 1 });
      expect(result).toMatchObject({
        matches: "meaning-and-words",
        hits: [{ evidenceId: "related", text: "Economic growth", offset: 0 }],
      });
    }
    expect(binaryReads.mock.calls.some(([path]) => vectorPaths.includes(path))).toBe(true);
  });

  it("applies the chosen evidence IDs before limiting either ranking", async () => {
    const { pages, client } = setup();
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
  });

  it("uses the allowlisted hosts for both rankings, including their subdomains", async () => {
    const { pages } = setup();
    await pages.save(
      page("allowed", { url: "https://docs.example.org/page", text: "Revenue projections" }),
    );
    await pages.save(
      page("excluded", { url: "https://notexample.org/page", text: "Revenue receipts" }),
    );
    await pages.embed("allowed");
    await pages.embed("excluded");

    const result = await pages.search("revenue", { limit: 2, hosts: ["example.org"] });
    expect(result.hits).toMatchObject([{ evidenceId: "allowed" }]);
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
});
