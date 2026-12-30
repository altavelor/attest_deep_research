import { expect, it } from "vitest";
import { webPagesToPrune } from "@application/use-cases/chat/rollbackLastTurn";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";

it("prunes uncited pages fetched at or after the turn started", () => {
  const startedAt = "2026-10-26T10:01:00.000Z";
  const page: ChatWebPageRecord = {
    evidenceId: "at-cutoff",
    fetchedAt: startedAt,
    usedAt: startedAt,
    url: "https://example.com/",
    finalUrl: "https://example.com/",
    title: "Example",
    snippet: "",
    contentType: "text/html",
    version: "fetch",
    truncated: false,
    status: "read",
    state: "words-only",
    chars: 1,
    chunks: 0,
    bytes: 1,
    cited: false,
  };

  expect(
    webPagesToPrune(
      [
        page,
        { ...page, evidenceId: "before-cutoff", fetchedAt: "2026-10-26T10:00:59.999Z" },
        { ...page, evidenceId: "cited-by-kept-answer", fetchedAt: "2026-10-26T10:01:00.001Z" },
        { ...page, evidenceId: "invalid-fetch-date", fetchedAt: "invalid" },
      ],
      startedAt,
      new Set(["cited-by-kept-answer"]),
    ),
  ).toEqual(["at-cutoff"]);
});
