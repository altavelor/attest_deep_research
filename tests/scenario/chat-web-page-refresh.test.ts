import { expect, it, vi } from "vitest";
import type { WebPageFetchResult } from "@application/ports";
import { refreshChatWebPage } from "@application/web";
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
  const fetch = async () =>
    ({
      ok: true,
      url,
      finalUrl: url,
      content: text,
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
  expect(await pages.get("citation")).toMatchObject({ cited: true, status: "read" });
  expect(await pages.text("citation")).toBe(text);
  await save(page("citation", { status: "read", text, version: "next" }), undefined, {
    cited: false,
  });
  expect(await pages.get("citation")).toMatchObject({ cited: true });
});
