import { McpLineFramer } from "@adapters/mcp";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("McpLineFramer", () => {
  it("joins chunks into lines across CRLF and split UTF-8 characters", () => {
    const lines: string[] = [];
    const framer = new McpLineFramer(100, (line) => lines.push(line));
    const snowman = bytes("☃");

    framer.push(bytes('{"a":"x'));
    framer.push(snowman.subarray(0, 1));
    framer.push(snowman.subarray(1));
    framer.push(bytes('"}\r\n\nnext\n'));

    expect(lines).toEqual(['{"a":"x☃"}', "", "next"]);
  });

  it("emits an overlong line once at the limit and skips its rest up to the newline", () => {
    const lines: string[] = [];
    const framer = new McpLineFramer(4, (line) => lines.push(line));

    framer.push(bytes("abc"));
    framer.push(bytes("defgh"));
    framer.push(bytes("ijk\nok\n"));

    expect(lines).toEqual(["abcde", "ok"]);
  });
});
