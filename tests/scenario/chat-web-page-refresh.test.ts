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

it("keeps the PDF facts of a refreshed page, takes a larger PDF and accepts a scan again only when the page was one", async () => {
  const { pages, settings } = setupChatWebPages();
  settings.embedding = null;
  const pdf = {
    pages: 1,
    fileBytes: 900,
    flagged: [{ page: 1, reasons: ["text-gap" as const] }],
  };
  const text = "[page 1]\n(no text layer)";
  const options = vi.fn<(options: unknown) => void>();
  const fetch = async (url: string, fetchOptions?: unknown) => {
    options(fetchOptions);
    return {
      ok: true,
      url,
      finalUrl: url,
      content: text,
      contentType: "application/pdf",
      bytes: 900,
      truncated: false,
      redirects: [],
      pdf: { ...pdf, noText: true as const },
    } satisfies WebPageFetchResult;
  };
  const scan = page("scan", { text, pdf: { ...pdf, noText: true } });
  const plain = page("plain", { text, pdf });
  await pages.save(scan);
  await pages.save(plain);
  const refresh = (id: string, extra: object = {}) =>
    refreshChatWebPage(pages, fetch, id === "scan" ? scan.url : plain.url, {
      evidenceId: id,
      signal: new AbortController().signal,
      ...extra,
    });

  await expect(refresh("scan")).resolves.toBe(true);
  await expect(refresh("plain", { maxPdfResponseBytes: 5_000 })).resolves.toBe(true);

  expect(options.mock.calls[0]![0]).toMatchObject({
    maxPdfResponseBytes: 32 * 1024 * 1024,
    acceptNoText: true,
  });
  expect(options.mock.calls[1]![0]).toMatchObject({ maxPdfResponseBytes: 5_000 });
  expect(options.mock.calls[1]![0]).not.toHaveProperty("acceptNoText");
  expect((await pages.get("scan"))?.pdf).toEqual({ ...pdf, noText: true });
});
