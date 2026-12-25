import { ageToolResults, type AgingCall } from "@core/research";
import type { ChatMessage } from "@core/agent";

const SNIPPET = "snippet-text ".repeat(40);

function searchPayload(count = 3): string {
  const results = Array.from({ length: count }, (_, i) => ({
    resultId: `r${i}`,
    evidenceId: `ev${i}`,
    url: `https://example.com/${i}`,
    title: `Title ${i}`,
    snippet: SNIPPET,
    rank: i + 1,
    query: "q",
  }));
  return JSON.stringify({ ok: true, queries: ["q"], results, diagnostics: { resultCount: count } });
}

function searchWith(diagnostics: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(searchPayload()), diagnostics });
}

function fetchPayload(): string {
  return JSON.stringify({
    ok: true,
    pages: [
      {
        ok: true,
        resultId: "r0",
        evidenceId: "ev0",
        url: "https://example.com/0",
        totalChars: 48_000,
        truncated: true,
        origin: "search-provider",
        head: SNIPPET.repeat(3),
        contentType: "text/html",
        imageIds: ["img_1", "img_2"],
        images: [{ imageId: "img_1", description: "D".repeat(300), sourceUrl: "https://x.test" }],
      },
      { ok: false, resultId: "r1", error: { code: "batch-output-limit", message: "full" } },
    ],
  });
}

function fetchUrlPayload(): string {
  return JSON.stringify({
    ok: true,
    resultId: "r9",
    url: "https://example.com/9",
    content: SNIPPET.repeat(5),
  });
}

function extractsPayload(): string {
  return JSON.stringify({
    ok: true,
    resultId: "r8",
    url: "https://example.com/8",
    totalChars: 48_000,
    extracts: [{ offset: 10, text: SNIPPET.repeat(5) }],
  });
}

function history(entries: Array<{ id: string; tool: string; round: number; content: string }>): {
  messages: ChatMessage[];
  calls: Map<string, AgingCall>;
} {
  const messages: ChatMessage[] = [{ role: "user", content: "question" }];
  const calls = new Map<string, AgingCall>();
  for (const entry of entries) {
    messages.push({ role: "tool", content: entry.content, toolCallId: entry.id });
    calls.set(entry.id, { tool: entry.tool, round: entry.round });
  }
  return { messages, calls };
}

describe("ageToolResults", () => {
  it("replaces old search and fetch results by handle-only stand-ins and leaves the rest alone", () => {
    const { messages, calls } = history([
      { id: "s", tool: "search_web", round: 1, content: searchPayload() },
      { id: "f", tool: "fetch_web_page", round: 2, content: fetchPayload() },
      { id: "u", tool: "fetch_url", round: 3, content: fetchUrlPayload() },
      { id: "find", tool: "find_in_pages", round: 1, content: searchPayload() },
      { id: "js", tool: "run_js", round: 1, content: searchPayload() },
      { id: "err", tool: "search_web", round: 1, content: `{"ok":false,"pad":"${SNIPPET}"}` },
      { id: "recent", tool: "search_web", round: 15, content: searchPayload() },
    ]);
    const before = JSON.stringify(messages);

    const outcome = ageToolResults(messages, calls, { currentRound: 18, triggerChars: 1 });

    expect(JSON.stringify(messages)).toBe(before);
    expect(outcome.replacements.map((item) => item.index)).toEqual([1, 2, 3]);
    const [search, fetch, fetchUrl] = outcome.replacements.map((item) => item.message);
    expect(search).toMatchObject({ role: "tool", toolCallId: "s" });
    expect(JSON.parse(search.content)).toMatchObject({
      aged: true,
      results: [
        { resultId: "r0", url: "https://example.com/0", title: "Title 0" },
        { resultId: "r1", url: "https://example.com/1", title: "Title 1" },
        { resultId: "r2", url: "https://example.com/2", title: "Title 2" },
      ],
    });
    expect(JSON.parse(fetch.content)).toMatchObject({
      aged: true,
      pages: [
        {
          resultId: "r0",
          url: "https://example.com/0",
          chars: 48_000,
          truncated: true,
          origin: "search-provider",
          imageIds: ["img_1", "img_2"],
          images: [{ imageId: "img_1", description: "D".repeat(120) }],
        },
        { resultId: "r1", failed: true, code: "batch-output-limit" },
      ],
    });
    expect(JSON.parse(fetchUrl.content)).toMatchObject({
      aged: true,
      pages: [{ resultId: "r9", url: "https://example.com/9", chars: SNIPPET.length * 5 }],
    });
    expect(JSON.parse(fetch.content).hint).toContain("pages marked failed were not read");
    expect([search, fetch, fetchUrl].some((m) => m.content.includes("snippet-text"))).toBe(false);
    const saved = [1, 2, 3].reduce(
      (sum, i, k) =>
        sum + messages[i].content.length - outcome.replacements[k].message.content.length,
      0,
    );
    expect(outcome).toMatchObject({ aged: 3, savedChars: saved });
  });

  it("keeps the last keepRounds rounds and the result size boundary", () => {
    const small = searchPayload(1);
    const entries = [
      { id: "kept", tool: "search_web", round: 7, content: searchPayload() },
      { id: "old", tool: "search_web", round: 6, content: searchPayload() },
      { id: "belowMin", tool: "search_web", round: 1, content: small },
      { id: "atMin", tool: "search_web", round: 1, content: small + " " },
    ];
    const { messages, calls } = history(entries);
    const options = {
      currentRound: 10,
      keepRounds: 3,
      triggerChars: 1,
      minResultChars: small.length + 1,
    };

    const indices = ageToolResults(messages, calls, options).replacements.map((r) => r.index);

    expect(indices).toEqual([2, 4]);
  });

  it("waits for the trigger, then ages everything eligible in one pass that is not repeated", () => {
    const payload = searchPayload();
    const { messages, calls } = history([
      { id: "a", tool: "search_web", round: 1, content: payload },
      { id: "b", tool: "search_web", round: 2, content: payload },
    ]);
    const options = { currentRound: 20, minResultChars: 1 };

    const below = ageToolResults(messages, calls, {
      ...options,
      triggerChars: payload.length * 2 + 1,
    });
    const pass = ageToolResults(messages, calls, { ...options, triggerChars: payload.length * 2 });
    const next = [...messages];
    for (const { index, message } of pass.replacements) next[index] = message;
    const again = ageToolResults(next, calls, { ...options, triggerChars: 1 });

    expect(below).toEqual({ replacements: [], aged: 0, savedChars: 0 });
    expect(pass.aged).toBe(2);
    expect(again).toEqual({ replacements: [], aged: 0, savedChars: 0 });
  });

  it("does not count an already aged stub toward the trigger", () => {
    const stub = JSON.stringify({
      aged: true,
      ok: true,
      results: Array.from({ length: 5 }, (_, i) => ({
        resultId: `r${i}`,
        url: `https://e.com/${i}`,
      })),
    });
    const fresh = searchPayload();
    const { messages, calls } = history([
      { id: "stub", tool: "search_web", round: 1, content: stub },
      { id: "fresh", tool: "search_web", round: 1, content: fresh },
    ]);

    const outcome = ageToolResults(messages, calls, {
      currentRound: 20,
      minResultChars: 1,
      triggerChars: fresh.length + 1,
    });

    expect(outcome.replacements).toEqual([]);
  });

  it("leaves unparseable payloads, unknown shapes, search warnings and fetched extracts unchanged", () => {
    const pad = SNIPPET.repeat(2);
    const { messages, calls } = history([
      { id: "text", tool: "search_web", round: 1, content: `not json ${pad}` },
      { id: "shape", tool: "search_web", round: 1, content: `{"ok":true,"other":"${pad}"}` },
      {
        id: "item",
        tool: "search_web",
        round: 1,
        content: `{"ok":true,"results":[{"title":"${pad}"}]}`,
      },
      { id: "pages", tool: "fetch_web_page", round: 1, content: `{"ok":true,"pages":"${pad}"}` },
      {
        id: "failedQuery",
        tool: "search_web",
        round: 1,
        content: searchWith({ failedQueryCount: 1 }),
      },
      { id: "degraded", tool: "search_web", round: 1, content: searchWith({ degraded: true }) },
      { id: "extracts", tool: "fetch_url", round: 1, content: extractsPayload() },
    ]);

    const outcome = ageToolResults(messages, calls, { currentRound: 20, triggerChars: 1 });

    expect(outcome.replacements).toEqual([]);
  });
});
