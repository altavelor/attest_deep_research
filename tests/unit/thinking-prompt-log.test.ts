import { buildRoundPromptDelta } from "@application/use-cases/research/thinkingPromptLog";
import type { ChatImagePart, ChatMessage } from "@core/agent/protocol";
import { MAX_PROMPT_SYSTEM_CHARS } from "@core/diagnosticsPromptTypes";

describe("buildRoundPromptDelta", () => {
  it("cuts a system message at the system cap and every other role at 6000 characters and counts images without their data", () => {
    const picture: ChatImagePart = {
      handle: "img_1",
      mimeType: "image/png",
      base64: "QUJD",
      width: 1,
      height: 1,
    };
    const service: ChatMessage = { role: "user", content: "Frame", images: [picture] };
    const delta = buildRoundPromptDelta(
      1,
      undefined,
      [
        { role: "system", content: "s".repeat(MAX_PROMPT_SYSTEM_CHARS) },
        { role: "system", content: "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 1) },
        { role: "assistant", content: "a".repeat(6_001) },
        { role: "user", content: "Look", images: [picture] },
        service,
      ],
      undefined,
      new Set([service]),
    );
    const [atCap, aboveCap, assistant, user, serviceDelta] = delta.messages;

    expect(atCap.content).toHaveLength(MAX_PROMPT_SYSTEM_CHARS);
    expect(atCap.truncatedChars).toBeUndefined();
    expect(aboveCap.content).toHaveLength(MAX_PROMPT_SYSTEM_CHARS);
    expect(aboveCap.truncatedChars).toBe(1);
    expect(assistant.content).toHaveLength(6_000);
    expect(assistant.truncatedChars).toBe(1);
    expect(assistant.images).toBeUndefined();
    expect(user.images).toBe(1);
    expect(serviceDelta).toEqual({ role: "user", chars: 5, images: 1 });
    expect(JSON.stringify(delta)).not.toContain("QUJD");
  });
});
