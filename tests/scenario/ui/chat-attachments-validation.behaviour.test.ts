// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { imageFile, openImageChat } from "../../support/chatImagesView";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { pngBytes } from "../../support/imageBytes";
import { takeNotices } from "../../support/obsidian";

const notices = () => takeNotices().map((notice) => notice.message);

beforeEach(installObsidianDomHelpers);

afterEach(() => {
  takeNotices();
  resetDom();
});

describe("refused pictures", () => {
  it("reports an unsupported clipboard file without discarding supported files in the same paste", async () => {
    const chat = await openImageChat();
    const pasted = await chat.paste([
      new File(["contents"], "unsupported.zip"),
      new File(["contents"], "supported.txt"),
    ]);

    expect(pasted.defaultPrevented).toBe(true);
    expect(notices()).toEqual(["unsupported.zip: This file type is not supported."]);
    expect(chat.one(".attest-chat__attachment-name").textContent).toBe("supported.txt");
  });

  it("names why a picture was not attached and keeps nothing of it", async () => {
    const chat = await openImageChat({ quotaBytes: 500 });
    const huge = imageFile("huge.png");
    Object.defineProperty(huge, "size", { value: 20 * 1024 * 1024 + 1 });
    const unreadable = imageFile("lost.png");
    Object.defineProperty(unreadable, "arrayBuffer", {
      value: () => Promise.reject(new Error("gone")),
    });

    await chat.paste([
      imageFile("fake.png", new TextEncoder().encode("not a picture")),
      huge,
      unreadable,
      imageFile("big\u202e.png", pngBytes(40, 30, 600)),
      ...["1", "2", "3", "4", "5"].map((name) => imageFile(`${name}.png`)),
    ]);

    expect(chat.pending()).toEqual(["1.png", "2.png", "3.png", "4.png"]);
    expect(chat.storedImages()).toHaveLength(4);
    expect(notices()).toEqual([
      [
        "fake.png: This file is not a supported image.",
        "huge.png: The file is larger than 20 MB.",
        "lost.png: The file could not be read.",
        "big_.png: The image was not saved: the image storage of this chat is full or cannot be written. Deleting old chats frees space.",
        "5.png: A question takes at most 4 images.",
      ].join("\n"),
    ]);

    const state = chat.manager.listSessions()[0]!;
    chat.manager.update(state.sessionId, {
      chatSettings: { ...state.chatSettings, researchMode: "deep-research" },
    });
    await chat.paste([imageFile("deep.png")]);
    expect(notices()).toEqual(["Images cannot be attached in Deep Research."]);
    chat.manager.update(state.sessionId, {
      chatSettings: { ...state.chatSettings, researchMode: "instant" },
    });

    chat.model.sees = false;
    const blind =
      "The selected model cannot view images. Choose a model with vision to attach them.";
    await chat.drop([imageFile("late.png")]);
    const rows = await chat.choose([imageFile("other.png")]);
    expect(rows).toEqual([expect.stringContaining(`Not added: ${blind}`)]);
    expect(notices()).toEqual([blind]);
    expect(chat.pending()).toHaveLength(4);
  });
});
