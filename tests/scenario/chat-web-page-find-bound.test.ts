import { MAX_PAGE_MATCHES } from "@adapters/chat-web/ChatWebPageFind";
import { indexedPages } from "../support/indexedPages";

it("collects a bounded number of matches from the pages of a chat", async () => {
  const run = await indexedPages({
    "https://example.test/a": "x ".repeat(MAX_PAGE_MATCHES + 10),
  });

  const counted = await run.retriever.findInIndex({
    pattern: "x",
    mode: "literal",
    limit: 5,
    countOnly: true,
  });

  expect(counted.totalCount).toBe(MAX_PAGE_MATCHES);
});
