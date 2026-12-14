import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { WebResultCapacityError } from "@application/sources";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { markdownSource, retrieved } from "../support/factories";

describe("ResearchEvidenceRegistry", () => {
  it("deduplicates index chunks and combines provenance", () => {
    const registry = new ResearchEvidenceRegistry();
    const chunk = retrieved("chunk-1", markdownSource("Notes/One.md"), "Evidence");

    registry.registerIndexChunk(chunk, { callId: "call-1", query: "first" });
    registry.registerIndexChunk(chunk, { callId: "call-2", query: "second" });

    const snapshot = registry.snapshot();
    expect(snapshot.evidence).toHaveLength(1);
    expect(snapshot.citations).toHaveLength(1);
    expect(snapshot.provenance).toEqual([
      {
        evidenceId: "chunk-1",
        calls: [
          { callId: "call-1", query: "first", tool: "search_index" },
          { callId: "call-2", query: "second", tool: "search_index" },
        ],
      },
    ]);
  });

  it("keeps both marks of a note read and found, and none for a page of an indexed run", () => {
    const { evidence } = createResearchToolRegistry({
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
      },
      searchProvider: { search: async () => [] },
      webPages: fakeChatWebPages(),
    });
    const source = markdownSource("Notes/One.md");
    const note = (evidenceId: string) =>
      evidence.registerNoteEvidence(
        { evidenceId, source, content: "Text" },
        { callId: "read", tool: "read_note" },
      );
    const hit = (id: string) =>
      evidence.registerIndexChunk(retrieved(id, source, "Text"), { callId: "find", query: "q" });
    note("read-first");
    hit("read-first");
    hit("found-first");
    note("found-first");
    const { resultId } = evidence.registerWebResult(
      { url: "https://example.com/a", title: "A", snippet: "s", rank: 1 },
      { callId: "search", query: "q" },
    );
    evidence.upgradeWebPage(resultId, {
      content: "Page",
      finalUrl: "https://example.com/a",
      truncated: false,
      callId: "load",
    });

    expect(
      evidence.snapshot().evidence.map((chunk) => [chunk.readDirectly, chunk.readFromVaultIndex]),
    ).toEqual([
      [true, true],
      [true, true],
      [undefined, undefined],
    ]);
  });

  it("canonicalizes duplicate web URLs and upgrades snippet evidence to page content", () => {
    const registry = new ResearchEvidenceRegistry({
      createHandle: () => "result-answer-a",
      now: () => new Date("2026-06-20T00:00:00.000Z"),
    });
    const first = registry.registerWebResult(
      {
        url: "HTTPS://Example.COM:443/path?q=1#section",
        title: "Example",
        snippet: "Search snippet",
        rank: 1,
      },
      { callId: "call-1", query: "first" },
    );
    const duplicate = registry.registerWebResult(
      {
        url: "https://example.com/path?q=1#other",
        title: "Duplicate",
        snippet: "Other snippet",
        rank: 2,
      },
      { callId: "call-2", query: "second" },
    );

    expect(duplicate).toEqual(first);
    registry.upgradeWebPage(first.resultId, {
      content: "Fetched page content",
      finalUrl: "https://www.example.com/final",
      truncated: false,
      callId: "call-3",
    });

    const snapshot = registry.snapshot();
    expect(snapshot.evidence).toHaveLength(1);
    expect(snapshot.evidence[0]).toMatchObject({
      id: first.evidenceId,
      text: "Fetched page content",
      source: {
        url: "https://example.com/path?q=1",
        wasContentFetched: true,
      },
    });
    expect(snapshot.provenance[0]?.calls).toHaveLength(3);
    expect(snapshot.provenance[0]?.page).toEqual({
      finalUrl: "https://www.example.com/final",
      truncated: false,
    });
  });

  it("lists any number of search results without taking page slots", () => {
    const registry = new ResearchEvidenceRegistry();
    const register = (index: number, fetch = false) =>
      registry.registerWebResult(
        { url: `https://example.com/${index}`, title: "Page", snippet: "Snippet", rank: 1 },
        { callId: fetch ? "url" : "search", query: "q", fetch },
      );

    for (let index = 0; index < 200; index += 1) register(index);

    expect(registry.snapshot().evidence).toHaveLength(200);
    expect(registry.remainingWebCapacity()).toBe(25);
    expect(register(7, true)).toEqual(register(7));
    expect(() => register(200, true)).not.toThrow();
  });

  it("charges one page slot per opened page, including a previously listed URL", () => {
    const registry = new ResearchEvidenceRegistry({ maxOpenedWebPages: 3 });
    const register = (index: number, fetch = false) =>
      registry.registerWebResult(
        { url: `https://example.com/${index}`, title: "Page", snippet: "Snippet", rank: 1 },
        { callId: fetch ? "url" : "search", query: "q", fetch },
      );
    const open = ({ resultId, canonicalUrl }: ReturnType<typeof register>) =>
      registry.upgradeWebPage(resultId, {
        content: "Page text",
        finalUrl: canonicalUrl,
        truncated: false,
        callId: "fetch",
      });

    open(register(0));
    const listed = register(1);
    expect(register(1, true)).toEqual(listed);
    open(listed);
    expect(registry.remainingWebCapacity()).toBe(1);

    const direct = register(2, true);
    expect(registry.remainingWebCapacity()).toBe(0);
    open(direct);
    const unread = register(3);
    expect(() => open(unread)).toThrow(WebResultCapacityError);
    expect(() =>
      registry.addWebPassages(unread.resultId, [{ offset: 0, text: "Passage" }], "read"),
    ).toThrow(WebResultCapacityError);
    expect(() => register(4, true)).toThrow(WebResultCapacityError);
  });

  it("returns the same snapshot until the registry changes", () => {
    const registry = new ResearchEvidenceRegistry();
    const first = registry.snapshot();
    expect(registry.snapshot()).toBe(first);

    const registered = registry.registerWebResult(
      { url: "https://example.com/page", title: "Page", snippet: "Snippet", rank: 1 },
      { callId: "search", query: "q" },
    );
    const listed = registry.snapshot();
    expect(listed).not.toBe(first);
    expect(registry.snapshot()).toBe(listed);

    registry.upgradeWebPage(registered.resultId, {
      content: "Page text",
      finalUrl: registered.canonicalUrl,
      truncated: false,
      callId: "fetch",
    });
    const opened = registry.snapshot();
    expect(opened).not.toBe(listed);

    const chunk = retrieved("chunk-1", markdownSource("Notes/One.md"), "Evidence");
    registry.registerIndexChunk(chunk, { callId: "index-1", query: "q" });
    const indexed = registry.snapshot();
    expect(indexed).not.toBe(opened);
    registry.registerIndexChunk(chunk, { callId: "index-2", query: "q" });
    const reindexed = registry.snapshot();
    expect(reindexed).not.toBe(indexed);

    registry.registerNoteEvidence(
      { evidenceId: "note-1", source: markdownSource("Notes/Two.md"), content: "Note" },
      { callId: "note", tool: "read_note" },
    );
    const noted = registry.snapshot();
    expect(noted).not.toBe(reindexed);

    const other = new ResearchEvidenceRegistry();
    other.registerIndexChunk(retrieved("chunk-2", markdownSource("Notes/Three.md"), "Other"), {
      callId: "other",
      query: "q",
    });
    registry.importRegisteredSnapshot(other.snapshot());
    expect(registry.snapshot()).not.toBe(noted);
  });

  it("keeps handles isolated and returns a detached frozen snapshot", () => {
    const first = new ResearchEvidenceRegistry({ createHandle: () => "first-handle" });
    const second = new ResearchEvidenceRegistry({ createHandle: () => "second-handle" });
    const registered = first.registerWebResult(
      { url: "https://example.com", title: "Example", snippet: "Snippet", rank: 1 },
      { callId: "call-1", query: "query" },
    );

    expect(first.resolveWebResult(registered.resultId)).toBeDefined();
    expect(second.resolveWebResult(registered.resultId)).toBeUndefined();

    const snapshot = first.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.evidence)).toBe(true);
    expect(() => (snapshot.evidence as unknown[]).push({})).toThrow();
  });

  it("builds the evidence of a page from its head and the passages returned, and cuts a new passage to the room left instead of dropping an earlier one", () => {
    const registry = new ResearchEvidenceRegistry({ createHandle: () => "handle" });
    const { resultId } = registry.registerWebResult(
      { url: "https://example.com/long", title: "Long", snippet: "s", rank: 1 },
      { callId: "search", query: "q" },
    );
    registry.upgradeWebPage(resultId, {
      content: "HEAD",
      finalUrl: "https://example.com/long",
      truncated: false,
      callId: "fetch",
    });

    registry.addWebPassages(resultId, [{ offset: 5000, text: "later passage" }], "find-1");
    registry.addWebPassages(resultId, [{ offset: 100, text: "early passage" }], "find-2");
    registry.addWebPassages(resultId, [{ offset: 106, text: "passage extended" }], "find-3");
    const ordered = registry.snapshot().evidence[0]!.text;
    const accepted = registry.addWebPassages(
      resultId,
      [{ offset: 9000, text: "x".repeat(16_000) }],
      "find-4",
    );
    const capped = registry.snapshot().evidence[0]!.text;

    expect(ordered).toBe(
      "HEAD\n\n[… offset 100 …]\nearly passage extended\n\n[… offset 5000 …]\nlater passage",
    );
    expect(capped.length).toBeLessThanOrEqual(16_000);
    expect(capped).toContain("[… offset 9000 …]");
    expect(capped).toContain("later passage");
    expect(capped).toContain("early passage extended");
    expect(accepted[0]!.text.length).toBeLessThan(16_000);
    expect(accepted[0]!.text.length).toBeGreaterThan(0);
  });

  it("keeps the head and the passages of a page when it is registered again at the same version with another head", () => {
    const open = (head: string, passages: [number, string][] = []) => {
      registry.upgradeWebPage(resultId, {
        content: head,
        finalUrl: "https://example.com/long",
        truncated: false,
        callId: "fetch",
        version: "v1",
      });
      for (const [offset, text] of passages)
        registry.addWebPassages(resultId, [{ offset, text }], "read");
      return registry.snapshot().evidence[0]!.text;
    };
    const registry = new ResearchEvidenceRegistry({ createHandle: () => "handle" });
    const { resultId } = registry.registerWebResult(
      { url: "https://example.com/long", title: "Long", snippet: "s", rank: 1 },
      { callId: "search", query: "q" },
    );

    open("", [[5000, "extract found by task"]]);
    const afterPlain = open("HEAD");
    const afterTask = open("", [[100, "range read before"]]);

    expect(afterPlain).toBe("HEAD\n\n[… offset 5000 …]\nextract found by task");
    expect(afterTask).toBe(
      "HEAD\n\n[… offset 100 …]\nrange read before\n\n[… offset 5000 …]\nextract found by task",
    );
  });

  it("cuts a passage to the room left at a text boundary, never inside a surrogate pair", () => {
    const registry = new ResearchEvidenceRegistry({ createHandle: () => "handle" });
    const { resultId } = registry.registerWebResult(
      { url: "https://example.com/long", title: "Long", snippet: "s", rank: 1 },
      { callId: "search", query: "q" },
    );
    registry.upgradeWebPage(resultId, {
      content: "HEAD",
      finalUrl: "https://example.com/long",
      truncated: false,
      callId: "fetch",
    });

    registry.addWebPassages(resultId, [{ offset: 100, text: "a".repeat(15_001) }], "read-1");
    const [second] = registry.addWebPassages(
      resultId,
      [{ offset: 50_000, text: "😀".repeat(2_000) }],
      "read-2",
    );

    expect(second!.text.length).toBeGreaterThan(200);
    expect(second!.text).toMatch(/^(?:😀)+$/u);
  });

  it("joins a passage that continues the head without a marker so a quote across them stays whole", () => {
    const registry = new ResearchEvidenceRegistry({ createHandle: () => "handle" });
    const { resultId } = registry.registerWebResult(
      { url: "https://example.com/long", title: "Long", snippet: "s", rank: 1 },
      { callId: "search", query: "q" },
    );
    const head = `${"a ".repeat(995)}the quote starts`;
    registry.upgradeWebPage(resultId, {
      content: head,
      finalUrl: "https://example.com/long",
      truncated: false,
      callId: "fetch",
    });

    registry.addWebPassages(
      resultId,
      [{ offset: head.length - 16, text: "the quote starts and ends here. Later text." }],
      "read-1",
    );
    registry.addWebPassages(resultId, [{ offset: 9_000, text: "far passage" }], "read-2");

    const text = registry.snapshot().evidence[0]!.text;
    expect(text).toContain("the quote starts and ends here.");
    expect(text).toContain("[… offset 9000 …]\nfar passage");
  });
});
