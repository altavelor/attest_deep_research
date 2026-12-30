import { describe, expect, it, vi } from "vitest";

import { ChatWebPageJobs } from "@adapters/chat-web/ChatWebPageJobs";
import { readPdfInfo, type PdfPageInfo } from "@core/chat/chatWebPage";
import { MAX_PDF_PAGES, PDF_RESPONSE_BYTES } from "@core/web";

import { MCP_CLAIMED_URL_CHARS, MCP_SERVER_ID_CHARS, MCP_STORED_TEXT_CHARS } from "@core/mcp";
import { chatId, folder, page, setupChatWebPages as setup } from "../support/chatWebPages";
import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";
import { runPastDeadline } from "../support/timers";

describe("chat web pages", () => {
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

  it("evicts oldest found pages before read pages, keeping the written and cited pages", async () => {
    const { pages } = setup({ maxBytes: 2850 });
    for (const [id, status] of [
      ["old-read", "read"],
      ["new-found", "found"],
      ["cited", "found"],
      ["old-found", "found"],
    ] as const) {
      await pages.save(page(id, { status, text: "x".repeat(200) }));
      if (id === "cited") await pages.markCited([id]);
    }
    const download = deferred<void>();
    pages.track("old-found", download.promise);
    await pages.save(page("new-found", { text: "x".repeat(200) }));
    await pages.save(page("next", { text: "y".repeat(400) }));
    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual([
      "old-read",
      "new-found",
      "cited",
      "next",
    ]);
    expect(pages.pending("old-found")).toBe(download.promise);
    download.resolve();
    await download.promise;
    expect(pages.pending("old-found")).toBeUndefined();
    await pages.save(page("next", { version: "second", text: "y".repeat(1600) }));
    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual(["cited", "next"]);
    expect(await pages.size()).toBeLessThanOrEqual(2850);
  });

  it("evicts the saved text of an MCP result before any downloaded page, whatever its age or status", async () => {
    const { pages } = setup({ maxBytes: 1_900 });
    const mcp = { serverId: "docs", serverName: "Docs", tool: "read", embed: false };
    await pages.save(page("old-read", { status: "read", text: "x".repeat(200) }));
    await pages.save(
      page("result", {
        url: "mcp://docs/result",
        finalUrl: "mcp://docs/result",
        status: "read",
        mcp,
        text: "y".repeat(200),
      }),
    );
    await pages.save(page("newer", { text: "z".repeat(400) }));

    expect((await pages.list()).map((entry) => entry.evidenceId)).toEqual(["old-read", "newer"]);
  });

  it("declines an uncited page that cannot fit beside cited data", async () => {
    const { pages, fileSystem, onWarning } = setup({ maxBytes: 1_000 });
    await pages.save(page("cited", { status: "read", text: "short" }));
    await pages.markCited(["cited"]);
    const expanded = page("cited", { status: "read", version: "updated", text: "x".repeat(1_200) });
    await pages.save(expanded);
    expect(await pages.size()).toBeGreaterThan(1_000);
    const before = fileSystem.filePaths();

    expect(await pages.save(page("new"))).toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith(
      new Error("The chat web index quota does not allow saving this page."),
    );
    expect(await pages.text("cited")).toBe(expanded.text);
    expect(fileSystem.filePaths()).toEqual(before);
  });

  it("rejects an oversized manifest before loading it and measures unexpected text files by actual bytes", async () => {
    const { pages, fileSystem, onWarning } = setup();
    const manifest = `${folder}/pages.json`;
    const text = `${folder}/pages/6f727068616e.txt`;
    await fileSystem.writeText(manifest, "invalid");
    await fileSystem.writeText(text, "café");
    const stat = fileSystem.stat.bind(fileSystem);
    const read = vi.spyOn(fileSystem, "readBinary");
    vi.spyOn(fileSystem, "stat").mockImplementation((path) =>
      path === manifest
        ? Promise.resolve({ kind: "file", size: 50_000_001, modifiedTime: 0 })
        : stat(path),
    );
    expect(await pages.list()).toEqual([]);
    expect(read).not.toHaveBeenCalledWith(manifest);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web pages manifest size."));
    expect(await pages.size()).toBe(50_000_006);
  });

  it("rejects a text file with a size that disagrees with the metadata before loading it", async () => {
    const { pages, fileSystem, onWarning } = setup({ maxPageChars: 12 });
    await pages.save(page("page", { text: "short" }));
    const path = `${folder}/pages/70616765.txt`;
    await fileSystem.writeText(path, "x".repeat(100));
    const read = vi.spyOn(fileSystem, "readBinary");
    expect(await pages.text("page")).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith(path);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web page text size."));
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

  it("recovers the old text and manifest when opening after a mid-write interruption", async () => {
    const { pages, reopen, fileSystem } = setup();
    await pages.save(page("transaction", { text: "old text" }));
    const installed = deferred<void>();
    const halted = deferred<void>();
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to.endsWith("/7472616e73616374696f6e.txt")) {
        installed.resolve();
        await halted.promise;
      }
    });
    const saving = pages.save(page("transaction", { text: "new text", version: "new" }));
    await installed.promise;
    vi.mocked(fileSystem.rename).mockRestore();
    try {
      const restored = reopen().open(chatId);
      expect(await restored.get("transaction")).toMatchObject({ version: "first" });
      expect(await restored.text("transaction")).toBe("old text");
    } finally {
      halted.reject(new Error("Interrupted write"));
      await saving;
    }
  });

  it("rolls back the new page and candidate evictions when the manifest rename throws after installing", async () => {
    const { pages, reopen, fileSystem } = setup({ maxBytes: 1_000 });
    await pages.save(page("existing", { text: "a".repeat(350) }));
    const rename = fileSystem.rename.bind(fileSystem);
    vi.spyOn(fileSystem, "rename")
      .mockImplementationOnce(async (from, to) => {
        await rename(from, to);
      })
      .mockImplementation(async (from, to) => {
        await rename(from, to);
        if (to === `${folder}/pages.json`) {
          vi.mocked(fileSystem.rename).mockRestore();
          throw new Error("Backup cleanup failed after install");
        }
      });
    expect(await pages.save(page("incoming", { text: "b".repeat(350) }))).toBeUndefined();
    const restored = reopen().open(chatId);
    expect((await restored.list()).map((entry) => entry.evidenceId)).toEqual(["existing"]);
    expect(await restored.text("existing")).toBe("a".repeat(350));
  });

  it("reads committed files when staging cleanup fails and retries cleanup before writing", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    const original = page("committed");
    const error = new Error("Staging directory unavailable");
    const removeFolder = vi.spyOn(fileSystem, "removeFolder").mockRejectedValue(error);

    expect(await pages.save(original)).toBeDefined();
    expect(await pages.text(original.evidenceId)).toBe(original.text);
    const restored = reopen().open(chatId);
    expect(await restored.text(original.evidenceId)).toBe(original.text);
    expect(await restored.save(page("next"))).toBeUndefined();
    expect(await restored.get("next")).toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith(error);

    removeFolder.mockRestore();
    expect(await restored.save(page("next"))).toBeDefined();
    expect(await fileSystem.exists(`${folder}/.pending`)).toBe(false);
  });

  it("reports a truncated journal and preserves all files when consistency cannot be established", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    await pages.save(page("existing"));
    const journal = `${folder}/.pending/journal.json`;
    const backup = `${folder}/.pending/0.bak`;
    await fileSystem.writeText(journal, '[{"path":"pages.json"');
    await fileSystem.writeText(backup, "previous bytes");
    const paths = fileSystem.filePaths();
    const restored = reopen().open(chatId);

    await expect(restored.text("existing")).rejects.toThrow("Chat web page recovery failed.");
    expect(onWarning).toHaveBeenCalledWith(new Error("Chat web page recovery failed."));
    expect(await restored.save(page("next"))).toBeUndefined();
    expect(fileSystem.filePaths()).toEqual(paths);
    expect(await fileSystem.readText(backup)).toBe("previous bytes");
    expect(await fileSystem.readText(journal)).toBe('[{"path":"pages.json"');
  });

  it("restores the manifest and text after a failed delete and removes both on retry", async () => {
    const { pages, reopen, fileSystem } = setup();
    const original = page("retry");
    await pages.save(original);
    const path = `${folder}/pages/7265747279.txt`;
    const manifest = `${folder}/pages.json`;
    const previous = await fileSystem.readText(manifest);
    const remove = fileSystem.removeReplaceable.bind(fileSystem);
    const error = new Error("Cannot delete page text");
    const failRemove = vi
      .spyOn(fileSystem, "removeReplaceable")
      .mockImplementation(async (entry) => {
        if (entry === path) throw error;
        await remove(entry);
      });

    await expect(pages.remove("retry")).rejects.toBe(error);
    const restored = reopen().open(chatId);
    expect(await fileSystem.readText(manifest)).toBe(previous);
    expect(await restored.text("retry")).toBe(original.text);
    failRemove.mockRestore();

    await pages.remove("retry");
    expect(await fileSystem.exists(path)).toBe(false);
    expect(await pages.list()).toEqual([]);
    expect(JSON.parse(await fileSystem.readText(manifest)).pages).toEqual([]);
  });

  it("rejects malformed or overlong evidence ids without changing a valid Unicode page", async () => {
    const { pages, onWarning } = setup();
    const valid = page("💥�", { text: "protected" });
    const malformed = "💥\ud800";
    await pages.save(valid);

    expect(await pages.save(page(malformed, { text: "collision" }))).toBeUndefined();
    await pages.recordFailure({ ...page(malformed), error: "fetch failed" });
    await expect(pages.remove(malformed)).rejects.toThrow("Invalid chat web evidence ID.");
    expect(await pages.save(page("é".repeat(63)))).toBeUndefined();
    expect(await pages.save(page("y".repeat(125)))).toBeDefined();
    expect(await pages.get(malformed)).toBeUndefined();
    expect(await pages.text(valid.evidenceId)).toBe(valid.text);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web evidence ID."));
  });

  it("refuses a stored manifest record whose evidence id would alias another file", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    const original = await pages.save(page("�"));
    const manifest = `${folder}/pages.json`;
    const current = JSON.parse(await fileSystem.readText(manifest));
    current.pages.push({ ...original, evidenceId: "\ud800" });
    await fileSystem.writeText(manifest, JSON.stringify(current));

    const restored = reopen().open(chatId);
    expect(await restored.list()).toEqual([]);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web page record."));
  });

  it("reopens the links stored with a page and refuses a record whose links are malformed", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    const links = [{ text: "Changelog", url: "https://example.org/changelog" }];
    await pages.save(page("linked", { links }));
    expect(await reopen().open(chatId).get("linked")).toMatchObject({ links });

    const manifest = `${folder}/pages.json`;
    const current = JSON.parse(await fileSystem.readText(manifest));
    current.pages[0].links = [{ text: "Changelog" }];
    await fileSystem.writeText(manifest, JSON.stringify(current));
    expect(await reopen().open(chatId).list()).toEqual([]);
    expect(onWarning).toHaveBeenCalledWith(new Error("Invalid chat web page record."));
  });

  it("reopens the PDF facts stored with a page and drops a malformed value without wiping the pages", async () => {
    const { pages, reopen, fileSystem } = setup();
    const pdf: PdfPageInfo = {
      pages: 3,
      fileBytes: 1_000,
      flagged: [{ page: 2, reasons: ["text-gap", "large-image"] }],
      noText: true,
    };
    await pages.save(page("scan", { pdf }));
    await pages.save(page("other"));
    expect(await reopen().open(chatId).get("scan")).toMatchObject({ pdf });

    const manifest = `${folder}/pages.json`;
    const malformed: unknown[] = [
      { ...pdf, flagged: [{ page: 2, reasons: ["unknown"] }] },
      { ...pdf, flagged: [{ page: 0, reasons: ["text-gap"] }] },
      { ...pdf, flagged: [pdf.flagged[0], pdf.flagged[0]] },
      { ...pdf, fileBytes: -1 },
      { ...pdf, noText: false },
      "scan",
    ];
    for (const value of malformed) {
      const current = JSON.parse(await fileSystem.readText(manifest));
      current.pages.find((entry: { evidenceId: string }) => entry.evidenceId === "scan").pdf =
        value;
      await fileSystem.writeText(manifest, JSON.stringify(current));
      const reopened = reopen().open(chatId);
      expect((await reopened.get("scan"))?.pdf).toBeUndefined();
      expect(await reopened.get("other")).toBeDefined();
    }
  });

  it("reads PDF facts up to the download limit and the page count limit", () => {
    const flagged = Array.from({ length: MAX_PDF_PAGES }, (_, index) => ({
      page: index + 1,
      reasons: ["text-gap"],
    }));
    const facts = { pages: MAX_PDF_PAGES, fileBytes: PDF_RESPONSE_BYTES, flagged };

    expect(readPdfInfo(facts)).toEqual(facts);
    expect(readPdfInfo({ ...facts, fileBytes: PDF_RESPONSE_BYTES + 1 })).toBeUndefined();
    expect(readPdfInfo({ ...facts, pages: MAX_PDF_PAGES + 1 })).toBeUndefined();
    expect(readPdfInfo({ ...facts, flagged: [...flagged, flagged[0]] })).toBeUndefined();
  });

  it("keeps at most 500 images of a page and reads their descriptions and positions tolerantly", async () => {
    const { pages, reopen, fileSystem } = setup();
    const images = Array.from({ length: 600 }, (_, index) => ({
      id: `page:${index}`,
      origin: "page" as const,
      alt: "Alt",
      sourceUrl: "https://example.org/",
      sourceLabel: "Page",
      description: `Image ${index}`,
      descriptionSource: "context" as const,
      position: { kind: "offset" as const, at: index },
    }));
    await pages.save(page("pictured", { images }));
    const manifest = `${folder}/pages.json`;
    const current = JSON.parse(await fileSystem.readText(manifest));
    expect(current.pages[0].images).toHaveLength(500);

    const [valid, badKind, badOffset, badSource, badText, tooLong, longest] =
      current.pages[0].images;
    tooLong.description = "x".repeat(301);
    longest.description = "x".repeat(300);
    badKind.position = { kind: "line", at: 1 };
    badOffset.position = { kind: "offset", at: -1 };
    badSource.descriptionSource = "guess";
    badText.description = 7;
    current.pages[0].images.push(...structuredClone(current.pages[0].images.slice(0, 100)));
    await fileSystem.writeText(manifest, JSON.stringify(current));
    const stored = (await reopen().open(chatId).get("pictured"))?.images ?? [];
    expect(stored[0]).toEqual(valid);
    expect(stored.slice(1, 5).map((image) => [image.description, image.descriptionSource])).toEqual(
      [
        ["Image 1", "context"],
        ["Image 2", "context"],
        [undefined, undefined],
        [undefined, undefined],
      ],
    );
    expect(stored.slice(1, 3).map((image) => image.position)).toEqual([undefined, undefined]);
    expect(stored[3]?.position).toEqual({ kind: "offset", at: 3 });
    expect([stored[5]?.description, stored[6]?.description]).toEqual([undefined, "x".repeat(300)]);
    expect(stored).toHaveLength(500);
  });

  it("counts an orphaned text file and preserves it while its manifest is missing", async () => {
    const { pages, fileSystem } = setup();
    const orphan = `${folder}/pages/6f727068616e.txt`;
    await fileSystem.writeText(orphan, "orphan");
    expect(await pages.size()).toBe(6);
    await expect(pages.remove("orphan")).rejects.toThrow(
      "The chat web pages manifest is temporarily missing.",
    );
    expect(await fileSystem.exists(orphan)).toBe(true);
    expect(await pages.size()).toBe(6);

    const readable = setup();
    await readable.pages.save(page("kept"));
    await readable.fileSystem.writeText(orphan, "orphan");
    await readable.pages.remove("orphan");
    expect(await readable.fileSystem.exists(orphan)).toBe(false);
  });

  it("keeps removal marks while a once written manifest stays missing", async () => {
    const { pages, fileSystem } = setup();
    await pages.save(page("gone"));
    await pages.remove("gone");
    const manifest = `${folder}/pages.json`;
    await fileSystem.rename(manifest, `${manifest}.moved`);
    expect(await pages.save(page("first"))).toBeUndefined();
    expect(await pages.save(page("second"))).toBeUndefined();
    await fileSystem.rename(`${manifest}.moved`, manifest);
    expect(await pages.save(page("gone"))).toBeUndefined();
  });

  it("clears an index with a foreign file and no manifest, keeping its pages removed", async () => {
    const { pages, fileSystem } = setup();
    await pages.save(page("stored"));
    const foreign = `${folder}/pages/73 2.txt`;
    await fileSystem.writeText(foreign, "conflict copy");
    await fileSystem.removeReplaceable(`${folder}/pages.json`);
    await pages.clear();
    expect(fileSystem.filePaths().filter((path) => path.endsWith(".txt"))).toEqual([]);
    expect(await pages.save(page("stored"))).toBeUndefined();
    expect(await pages.save(page("another"))).toMatchObject({ evidenceId: "another" });
  });

  it("reads pages written under a larger platform limit and applies the local cap to new saves", async () => {
    const { pages, reopen } = setup({ maxPageChars: 100 });
    const desktopPage = page("desktop", { text: "x".repeat(40) });
    await pages.save(desktopPage);
    const mobilePages = reopen(12).open(chatId);
    expect(await mobilePages.text("desktop")).toBe(desktopPage.text);
    expect(await mobilePages.save(page("mobile", { text: desktopPage.text }))).toMatchObject({
      chars: 12,
      truncated: true,
    });
    expect(await mobilePages.text("desktop")).toBe(desktopPage.text);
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

  it("waits for the queued, downloading and embedding jobs of the selected pages alone", async () => {
    const jobs = new ChatWebPageJobs();
    const never = () => deferred<void>().promise;
    const download = never();
    const embedding = never();
    jobs.expect(never());
    jobs.expect(never(), { url: "https://a.test/", evidenceId: "web:a" });
    jobs.watch(jobs.downloads, "web:a", download, download);
    jobs.watch(jobs.embeddings, "web:a", { model: "m", promise: embedding, abort() {} }, embedding);
    const settle = (id: string) => jobs.settle({ timeoutMs: 25, evidenceIds: [id] });

    expect(await runPastDeadline(25, () => settle("web:a"))).toEqual({ pending: 3 });
    expect(await settle("web:b")).toEqual({ pending: 0 });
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

  it("retains download ownership until completion and revokes it on removal", async () => {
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
    expect(pages.pending("removed")).toBe(download.promise);
    const pending = pages.embed("removed");
    await requested.promise;
    const removal = pages.remove("removed");
    expect(pages.pending("removed")).toBeUndefined();
    const reread = deferred<void>();
    pages.track("removed", reread.promise);
    pages.track("removed", Promise.resolve());
    await removal;
    embedded.resolve({ model: "model-a", embeddings: [[1, 0]] });
    download.resolve();
    await pending;
    expect(await fileSystem.exists(`${folder}/vectors`)).toBe(false);
    expect(await pages.save(page("removed"))).toBeUndefined();
    expect(await pages.get("removed")).toBeUndefined();
    expect(pages.pending("removed")).toBe(reread.promise);
    expect(await pages.save(page("removed", { status: "read" }))).toMatchObject({ status: "read" });
    reread.resolve();
    await reread.promise;
    expect(pages.pending("removed")).toBeUndefined();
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
    expect(fileSystem.filePaths()).toEqual([folder + "/pages.json"]);
    const next = pages.background;
    expect(next.aborted).toBe(false);
    await store.dispose();
    expect(next.aborted).toBe(true);
    expect(await pages.save(page("late"))).toBeUndefined();
  });
  it("sends the text of an MCP result to the embedder only when its record and the server's current consent allow it, even for the background repair", async () => {
    const { pages, client, onWarning, settings } = setup();
    settings.mcpEmbedAllowed = (serverId) => serverId === "docs";
    const mcp = (id: string, embed: boolean, serverId = "docs") =>
      page(id, {
        url: `mcp://${serverId}/${id}`,
        finalUrl: `mcp://${serverId}/${id}`,
        mcp: { serverId, serverName: "Docs", tool: "read", embed },
        text: `${id} body`,
      });
    await pages.save(mcp("private", false));
    await pages.save(mcp("shared", true));
    await pages.save(mcp("revoked", true, "gone"));
    await pages.embed("private");
    await pages.embed("shared");
    await pages.embed("revoked");
    const sent = () => vi.mocked(client.embed).mock.calls.flatMap(([request]) => request.input);
    expect(sent().join(" ")).toContain("shared body");
    expect(sent().join(" ")).not.toContain("private body");
    expect(sent().join(" ")).not.toContain("revoked body");

    await pages.save(mcp("private", false));
    await pages.search("body", { limit: 5 });
    await settle();
    expect(sent().join(" ")).not.toContain("private body");
    expect(sent().join(" ")).not.toContain("revoked body");
    expect(await pages.get("private")).toMatchObject({ state: "words-only" });
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("keeps the origin of MCP text across a reopen and treats a manifest with a malformed origin as damaged", async () => {
    const { pages, reopen, fileSystem, onWarning } = setup();
    const mcp = {
      serverId: "docs",
      serverName: "Docs",
      tool: "read",
      claimedUrl: "https://e.example/x",
      embed: false,
    };
    await pages.save(page("held", { url: "mcp://docs/held", finalUrl: "mcp://docs/held", mcp }));
    expect(await reopen().open(chatId).get("held")).toMatchObject({ mcp });

    const manifest = `${folder}/pages.json`;
    const intact = await fileSystem.readText(manifest);
    const long = "x".repeat(MCP_STORED_TEXT_CHARS + 1);
    const damages = [
      '"embed":"no"',
      '"serverId":7',
      `"serverId":"${"s".repeat(MCP_SERVER_ID_CHARS + 1)}"`,
      '"mcp":null',
      '"mcp":[]',
      `"serverName":"${long}"`,
      `"claimedUrl":"${"u".repeat(MCP_CLAIMED_URL_CHARS + 1)}"`,
    ];
    for (const damage of damages) {
      const key = damage.split(":")[0]!;
      const damaged = intact.replace(
        key === '"mcp"' ? /"mcp":\{[^}]*\}/u : new RegExp(`${key}:("[^"]*"|\\w+)`, "u"),
        damage,
      );
      expect(damaged).not.toBe(intact);
      await fileSystem.writeText(manifest, damaged);
      expect(await reopen().open(chatId).list()).toEqual([]);
      expect(onWarning).toHaveBeenLastCalledWith(new Error("Invalid chat web page record."));
    }
  });
});
