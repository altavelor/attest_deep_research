import { expect, it, vi } from "vitest";
import type { WebPageFetchResult } from "@application/ports";
import { refreshChatWebPage } from "@application/web";
import { eventually } from "../support/async";
import { deferred } from "../support/subAgentSessions";
import { page, setupChatWebPages } from "../support/chatWebPages";

it("protects a newly reread citation before a queued write can evict it", async () => {
  const { pages, settings } = setupChatWebPages({ maxBytes: 1_000 });
  settings.embedding = null;
  const save = pages.save.bind(pages);
  const contested = page("uncited", { text: "b".repeat(350) });
  let contender: ReturnType<typeof save> | undefined;
  vi.spyOn(pages, "save").mockImplementation((input, signal, options) => {
    const saved = save(input, signal, options);
    contender = save(contested);
    return saved;
  });
  const { url } = page("citation");
  const text = "a".repeat(350);
  const pageLinks = [{ text: "Source", url: "https://example.org/source" }];
  const fetch = async () =>
    ({
      ok: true,
      url,
      finalUrl: url,
      content: text,
      pageLinks,
      contentType: "text/plain",
      bytes: text.length,
      truncated: false,
      redirects: [],
    }) satisfies WebPageFetchResult;

  await expect(
    refreshChatWebPage(pages, fetch, url, {
      evidenceId: "citation",
      cited: true,
      signal: new AbortController().signal,
    }),
  ).resolves.toBe(true);
  expect(contender).toBeDefined();
  expect(await contender).toBeUndefined();
  expect(await pages.get("citation")).toMatchObject({
    cited: true,
    status: "found",
    links: pageLinks,
  });
  expect(await pages.text("citation")).toBe(text);
  await save(page("citation", { status: "read", text, version: "next" }), undefined, {
    cited: false,
  });
  expect(await pages.get("citation")).toMatchObject({ cited: true });
});

it("embeds the refreshed version even while an older embedding is pending", async () => {
  const { pages, client, chunks } = setupChatWebPages();
  const original = page("refresh", { text: "Old page text." });
  await pages.save(original);
  await pages.markRead(original.evidenceId);
  const started = deferred<void>();
  const oldEmbedding = deferred<{ model: string; embeddings: number[][] }>();
  vi.mocked(client.embed).mockImplementationOnce(() => {
    started.resolve();
    return oldEmbedding.promise;
  });
  const old = pages.embed(original.evidenceId);
  await started.promise;
  const replacement = "New page text.";
  const refresh = refreshChatWebPage(
    pages,
    async () => ({
      ok: true,
      url: original.url,
      finalUrl: original.url,
      content: replacement,
      contentType: "text/plain",
      bytes: replacement.length,
      truncated: false,
      redirects: [],
    }),
    original.url,
    { evidenceId: original.evidenceId, signal: new AbortController().signal },
  );
  try {
    await eventually(async () => {
      expect(await pages.get(original.evidenceId)).toMatchObject({ state: "indexed", chunks: 1 });
      expect(await pages.text(original.evidenceId)).toBe(replacement);
    });
    await expect(refresh).resolves.toBe(true);
    expect(await pages.get(original.evidenceId)).toMatchObject({ status: "read" });
  } finally {
    oldEmbedding.resolve({ model: "model-a", embeddings: [[1, 0]] });
    await Promise.all([old, refresh]);
  }
  expect((await chunks()).map(({ text }) => text)).toEqual([replacement]);
});
