import { describe, expect, it } from "vitest";

import {
  chatWebFragmentRangeText,
  ChatWebPageFragmentCache,
  chatWebPageFragments,
} from "@adapters/chat-web/ChatWebPageFragments";
import { EMBEDDING_CHAR_LIMIT, embedWebPage } from "@adapters/chat-web/ChatWebPageVectors";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { pagePositions } from "@core/web";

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

const cut = (text: string, chunkSize: number, chunkOverlap = 0, contentType?: string) =>
  chatWebPageFragments(record(contentType), text, { chunkSize, chunkOverlap });

describe("chat web page fragments", () => {
  it("keeps every start the splitter yields and reads a range ending inside another whole", () => {
    const ranges = (fragments: ReturnType<typeof cut>) =>
      fragments.map(({ start, end }) => [start, end]);
    expect(ranges(cut("abcdeabcde abc abcd abcd abcdeabcde abcde\n\na\n\n", 40, 6))).toEqual([
      [0, 40],
      [36, 44],
    ]);
    const long = `${"abcde".repeat(11)} abcdefgabcdefg ab a`;
    const text = `abcdefgabcdefg\n\n${long}\n\nabcde `;
    const nested = cut(text, 40, 6);
    expect(ranges(nested)).toEqual([
      [0, 14],
      [16, 56],
      [50, 90],
      [87, 98],
      [88, 91],
    ]);
    expect(chatWebFragmentRangeText(text, nested.slice(2))).toBe(text.slice(50, 98));
  });

  it("has the identifiers of the vectors up to the embedding limit and runs to the end", async () => {
    const text = "Forty characters of ordinary page text.\n\n".repeat(7_500);
    const chunking = { chunkSize: 800, chunkOverlap: 120 };
    const vectors = await embedWebPage(
      record(),
      text,
      {
        ...chunking,
        model: "model-a",
        key: "s/model-a",
        batchSize: 1_000,
        client: {
          listModels: async () => [],
          embed: async ({ model, input }) => ({ model, embeddings: input.map(() => [1]) }),
        },
      },
      new AbortController().signal,
    );
    const fragments = chatWebPageFragments(record(), text, chunking);
    const embedded = fragments.filter((fragment) => fragment.start < EMBEDDING_CHAR_LIMIT);
    expect(embedded.map(({ id, text }) => [id, text])).toEqual(
      vectors.map(({ id, text }) => [id, text]),
    );
    expect(fragments.at(-1)).toMatchObject({
      ordinal: fragments.length - 1,
      count: fragments.length,
      end: text.trimEnd().length,
    });
  });

  it("reads neighbouring fragments as one slice without repeating their overlap", () => {
    const text = "aaaa bbbb\n\ncccc dddd\n\neeee ffff\n\ngggg hhhh\n\niiii jjjj\n\nkkkk llll";
    const fragments = cut(text, 16, 5);
    expect(fragments[3]).toMatchObject({
      id: "page#27",
      ordinal: 3,
      count: 6,
      start: 27,
      end: 42,
      text: "ffff\n\ngggg hhhh",
    });
    expect(chatWebFragmentRangeText(text, fragments.slice(2, 5))).toBe(
      "dddd\n\neeee ffff\n\ngggg hhhh\n\niiii jjjj",
    );
  });

  it("gives each fragment the headings in force at its start, outermost first", () => {
    const text = [
      "Lead paragraph before any heading.",
      "# Title ##",
      "## First part",
      "Body of the first part of the page.",
      "## Second part",
      "Body of the second part of the page.",
      "# Appendix",
      "Body of the appendix, closing the page.",
    ].join("\n\n");
    const paths = new Map(cut(text, 40).map((part) => [part.text, part.headingPath]));
    expect(paths.get("Lead paragraph before any heading.")).toEqual([]);
    expect(paths.get("Body of the first part of the page.")).toEqual(["Title", "First part"]);
    expect(paths.get("Body of the second part of the page.")).toEqual(["Title", "Second part"]);
    expect(paths.get("Body of the appendix, closing the page.")).toEqual(["Appendix"]);
  });

  it("reads underlined headings and ignores marks inside fenced code", () => {
    const text = [
      "Guide\n=====",
      "```bash npm i ```",
      "Setup\n-----",
      "```sh\n``` still open\n# not a heading\n```",
      "- item\n---",
      "Two lines of\nprose\n---",
      "Closing body text of the whole guide.",
    ].join("\n\n");
    expect(cut(text, 40).at(-1)!.headingPath).toEqual(["Guide", "Setup"]);
    const hostile = `# A\n\n${"`".repeat(100_000)}\u2028x`;
    expect(pagePositions(hostile, [100_000], { pdfPages: false })).toEqual([
      { headingPath: ["A"] },
    ]);
  });

  it("cleans and bounds heading titles taken from untrusted page text", () => {
    const [long] = cut(`# ${"word ".repeat(100)}`, 800);
    expect(long!.headingPath).toEqual(["word ".repeat(24).trim()]);
    const [dirty] = cut("Ann\u0007ual\u2028report\n---", 800);
    expect(dirty!.headingPath).toEqual(["Ann ual report"]);
  });

  it("numbers PDF pages from marker lines in range and reads none in other content", () => {
    const text = [
      "[page 1]\nsee [page 9] here",
      "still on page one",
      "[page 7] is cited",
      "[page 0]\n[page 201]",
      "and the text after them",
      "[page 200]\nthe last page",
    ].join("\n\n");
    const pdf = cut(text, 30, 0, "application/pdf");
    expect(pdf.map((fragment) => fragment.pdfPage)).toEqual([1, 1, 1, 1, 1, 200]);
    expect(cut(text, 30).every((fragment) => fragment.pdfPage === undefined)).toBe(true);
  });

  it("derives a page again once its text, content type or chunking changes", () => {
    const cache = new ChatWebPageFragmentCache();
    const text = "[page 2]\nbody\n\ncccc dddd";
    const plain = { chunkSize: 16, chunkOverlap: 0 };
    const first = cache.read(record(), text, plain);
    expect(cache.read(record(), text, plain)).toBe(first);
    const overlapped = cache.read(record(), text, { chunkSize: 16, chunkOverlap: 5 });
    expect(overlapped[1]!.start).toBeLessThan(first[1]!.start);
    const whole = { chunkSize: 800, chunkOverlap: 5 };
    expect(cache.read(record(), text, whole)).toHaveLength(1);
    expect(cache.read(record(), "other", whole)[0]!.text).toBe("other");
    expect(cache.read(record(), text, plain)[0]!.pdfPage).toBeUndefined();
    expect(cache.read(record("application/pdf"), text, plain)[0]!.pdfPage).toBe(2);
  });

  it("keeps pages up to its room and evicts the least recently read", () => {
    const cache = new ChatWebPageFragmentCache(30);
    const read = (evidenceId: string, chars: number) =>
      cache.read({ ...record(), evidenceId }, "x".repeat(chars), null);
    const first = read("first", 10);
    for (let turn = 0; turn < 3; turn += 1) expect(read("first", 10)).toBe(first);
    const second = read("second", 20);
    expect(read("first", 10)).toBe(first);
    read("third", 1);
    expect(read("first", 10)).toBe(first);
    expect(read("second", 20)).not.toBe(second);
  });
});
