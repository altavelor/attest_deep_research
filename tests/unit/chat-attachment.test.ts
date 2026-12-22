import { describe, expect, it } from "vitest";

import { isChatAttachment } from "@core/chat/chatAttachment";
import { parseSavedChat } from "@core/chat/savedChat";
import { nextUserMessage } from "@core/conversation";
import { isAnswerImage } from "@core/media";

const attachment = {
  id: "a-1",
  chatImage: "image_1",
  mimeType: "image/png" as const,
  width: 40,
  height: 30,
  bytes: 100,
  name: "shot.png",
};

describe("chat attachments", () => {
  it("accepts a stored picture and rejects ids, types, sizes and names it cannot trust", () => {
    const rows: Array<[object, boolean]> = [
      [{}, true],
      [{ name: undefined }, true],
      [{ name: "n".repeat(120) }, true],
      [{ name: "n".repeat(121) }, false],
      [{ id: "../a" }, false],
      [{ chatImage: "a".repeat(65) }, false],
      [{ mimeType: "image/svg+xml" }, false],
      [{ width: 0 }, false],
      [{ height: 1.5 }, false],
      [{ bytes: "100" }, false],
    ];

    for (const [change, valid] of rows) {
      expect([change, isChatAttachment({ ...attachment, ...change })]).toEqual([change, valid]);
    }
  });

  it("stores them on the question and drops the invalid ones of a saved chat", () => {
    const [message] = nextUserMessage([], "Q", [], undefined, false, [attachment]);
    const foreign = { ...attachment, id: "a-2", base64: "AAAA", name: "to\u202eol.png" };
    const load = (attachments: unknown) =>
      parseSavedChat({
        schemaVersion: 4,
        id: "chat-1",
        title: "T",
        createdAt: "t",
        updatedAt: "t",
        messages: [{ ...message, attachments }],
        lastAnswer: null,
        attachedContextPaths: [],
        chatSettings: { chatModelProfileId: "m", searchMode: "none" },
      })!.messages[0]!;

    expect(message?.attachments).toEqual([attachment]);
    expect(load([attachment, { ...attachment, id: "../x" }, foreign]).attachments).toEqual([
      attachment,
      { ...attachment, id: "a-2", name: "to_ol.png" },
    ]);
    expect(load(Array.from({ length: 9 }, () => attachment)).attachments).toHaveLength(4);
    expect(load("junk")).not.toHaveProperty("attachments");
    expect(load("junk").content).toBe("Q");

    const image = { id: "img_1", alt: "", sourceUrl: "attachment", sourceLabel: "shot.png" };
    expect(isAnswerImage({ ...image, chatImage: "image_1" })).toBe(true);
    expect(isAnswerImage(image)).toBe(false);
  });
});
