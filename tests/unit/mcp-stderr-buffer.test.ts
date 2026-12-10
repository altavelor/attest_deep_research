import { McpStderrBuffer } from "../../src/adapters/mcp/stderrBuffer";

describe("McpStderrBuffer", () => {
  it("keeps the masked tail without a fragment of a secret cut at its start", () => {
    const buffer = new McpStderrBuffer(12, ["LONGSECRETVALUE"]);

    buffer.append("LONGSECRETVALUE");
    buffer.append("LONGSECRETVALUE");

    expect(buffer.text()).toBe("dacted]");
    const wide = new McpStderrBuffer(40, ["SECRET"]);
    wide.append("one\n\u0007SECRET\n\n");
    expect(wide.lastLine()).toBe("\\u0007[redacted]");
  });
});
