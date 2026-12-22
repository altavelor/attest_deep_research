// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { imageFile, openImageChat } from "../../support/chatImagesView";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { takeNotices } from "../../support/obsidian";

beforeEach(installObsidianDomHelpers);

afterEach(() => {
  takeNotices();
  resetDom();
});

describe("sending pictures", () => {
  it("moves them into the chat with the question and refuses them once the model cannot see", async () => {
    const chat = await openImageChat();
    await chat.paste([imageFile("shot.png")]);

    await chat.send("What is shown?");

    const state = chat.manager.listSessions()[0]!;
    const [attachment] = state.messages[0]!.attachments!;
    expect(chat.research.requests[0]!.attachments).toEqual([attachment]);
    expect(chat.pending()).toEqual([]);
    expect(chat.sent()).toEqual(["shot.png"]);
    expect((await chat.repository.loadChat(state.chatId!))?.messages[0]?.attachments).toEqual([
      attachment,
    ]);
    expect(chat.storedImages()).toEqual([
      `.attest/chat-images/${state.chatId}/${attachment!.chatImage}.png`,
    ]);

    chat.research.end(0);
    await settle();
    await chat.paste([imageFile("next.png")]);
    chat.model.sees = false;
    await chat.send("And this one?");

    expect(chat.research.requests).toHaveLength(1);
    expect([chat.pending(), chat.textarea().value]).toEqual([["next.png"], "And this one?"]);
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      "The selected model cannot view images. Choose a model with vision to attach them.",
    ]);

    chat.model.sees = true;
    await chat.send("And this one?");
    expect(chat.research.requests[1]).toMatchObject({
      attachments: [{ name: "next.png" }],
      earlierAttachments: [attachment],
    });
    chat.research.end(1);
    await settle();
    await chat.view.onClose();
  });
});
