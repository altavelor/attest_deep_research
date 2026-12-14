import { describe, expect, it } from "vitest";

import { chatWebTextChunks } from "@adapters/chat-web/ChatWebPageVectors";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";

import { page } from "../support/chatWebPages";

const record = (contentType = "text/html"): ChatWebPageRecord => ({
  ...page("page", { contentType }),
  state: "words-only",
  chars: 0,
  chunks: 0,
  bytes: 0,
  fetchedAt: "2026-01-01T00:00:00.000Z",
  usedAt: "2026-01-01T00:00:00.000Z",
  cited: false,
});

describe("chat web page fragments", () => {
  it("keeps one fragment per offset, in order, when the splitter repeats or steps back", () => {
    const ranges = (text: string) =>
      chatWebTextChunks(record(), text, { chunkSize: 40, chunkOverlap: 6 }).map((chunk) => [
        chunk.offset,
        chunk.offset + chunk.text.length,
      ]);
    expect(ranges("abcdeabcde abc abcd abcd abcdeabcde abcde\n\na\n\n")).toEqual([
      [0, 40],
      [36, 44],
    ]);
    const long = `${"abcde".repeat(11)} abcdefgabcdefg ab a`;
    expect(ranges(`abcdefgabcdefg\n\n${long}\n\nabcde `)).toEqual([
      [0, 14],
      [16, 56],
      [50, 90],
      [87, 98],
    ]);
  });
});
