import { parseQuoteReply } from "@adapters/research-tools/web/extractorReply";

describe("parseQuoteReply", () => {
  it("keeps the strings that closed before a cut, honours escapes and fences, and reads nothing from a reply that is not an array", () => {
    const read = (reply: string, cut: boolean) => parseQuoteReply(reply, cut);

    expect([
      read('["say \\"hi\\" a\\\\b","next', true),
      read('["whole","half\\', true),
      read('```json\n["whole","hal', true),
      read('```json\n["a", 7, "b"]\n```', false),
      read('["a","b"]', true),
      read('{"quotes":["a"]}', true),
      read('Sure! ["a","b', true),
      read('["a","b', false),
      read('["a",["b"],"c', true),
    ]).toEqual([
      ['say "hi" a\\b'],
      ["whole"],
      ["whole"],
      ["a", "b"],
      ["a", "b"],
      [],
      [],
      [],
      ["a"],
    ]);
  });
});
