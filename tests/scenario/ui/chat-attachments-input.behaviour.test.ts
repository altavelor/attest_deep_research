// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { imageFile, openImageChat } from "../../support/chatImagesView";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { pngBytes } from "../../support/imageBytes";
import { trackObjectUrls, type ObjectUrlTracker } from "../../support/objectUrls";
import { takeNotices } from "../../support/obsidian";
import { readStyles } from "../../support/readStyles";
import { deferred } from "../../support/subAgentSessions";

let urls: ObjectUrlTracker;

beforeEach(() => {
  installObsidianDomHelpers();
  urls = trackObjectUrls();
});

afterEach(() => {
  takeNotices();
  resetDom();
  urls.restore();
});

describe("pictures handed to the composer", () => {
  it("attaches files from a mixed clipboard while leaving its text available for native paste", async () => {
    const chat = await openImageChat();
    const pasted = await chat.paste(
      [imageFile("clipboard.png"), new File(["# Notes"], "clipboard.md")],
      "Question about the attachments",
    );

    expect(pasted.defaultPrevented).toBe(false);
    expect(chat.pending()).toEqual(["clipboard.png"]);
    expect(chat.one(".attest-chat__attachment-name").textContent).toBe("clipboard.md");
  });

  it("takes them from paste, drop and the add window, leaves text alone and releases what is removed", async () => {
    const chat = await openImageChat();

    const text = await chat.paste([], "just text");
    expect([text.defaultPrevented, chat.pending()]).toEqual([false, []]);
    const pasted = await chat.paste([imageFile("shot.png")]);
    expect(pasted.defaultPrevented).toBe(true);
    const dropped = await chat.drop([imageFile("photo.png"), new File(["text"], "notes.md")]);
    expect(dropped.defaultPrevented).toBe(true);
    await chat.choose([imageFile("chosen.png")]);

    expect(chat.pending()).toEqual(["shot.png", "photo.png", "chosen.png"]);
    expect(chat.one(".attest-chat__attachment-name").textContent).toBe("notes.md");
    expect(chat.storedImages()).toHaveLength(3);
    expect(urls.live()).toHaveLength(3);

    chat.one<HTMLButtonElement>('[aria-label="Remove photo.png"]').click();
    await settle();
    expect(chat.pending()).toEqual(["shot.png", "chosen.png"]);
    expect(chat.storedImages()).toHaveLength(2);
    expect(urls.live()).toHaveLength(2);

    chat.model.sees = false;
    await chat.paste([imageFile("sheet.png")], "cell text");
    expect(takeNotices()).toEqual([]);

    chat.model.sees = true;
    chat.one<HTMLButtonElement>(".attest-chat__image-open").click();
    await settle();
    expect(document.body.querySelector(".attest-lightbox__image")).not.toBeNull();
    expect(document.body.querySelector(".attest-lightbox .attest-artifact__source")).toBeNull();
    chat
      .one(".attest-lightbox", document.body)
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    const sessionId = chat.manager.listSessions()[0]!.sessionId;
    await chat.fileSystem.remove(chat.storedImages()[0]!);
    await chat.paste([imageFile("third.png")]);
    expect(document.body.querySelectorAll(".attest-chat__image-open.is-unavailable")).toHaveLength(
      1,
    );

    const starting = vi.spyOn(chat.manager, "isRunStarting").mockReturnValue(true);
    chat.one<HTMLButtonElement>('[aria-label="Remove third.png"]').click();
    await settle();
    expect(chat.pending()).toEqual(["shot.png", "chosen.png"]);
    expect(chat.storedImages()).toHaveLength(2);
    starting.mockRestore();

    const slow = imageFile("slow.png");
    const read = deferred<ArrayBuffer>();
    Object.defineProperty(slow, "arrayBuffer", { value: () => read.promise });
    const field = chat.textarea();
    await chat.paste([slow]);
    chat.manager.discardSession(sessionId);
    read.resolve(pngBytes(40, 30).buffer);
    await settle();
    expect(chat.storedImages()).toEqual([]);

    await chat.view.onClose();
    await chat.paste([imageFile("closed.png")], "", field);
    expect(chat.storedImages()).toEqual([]);
    expect(urls.live()).toEqual([]);
    expect(readStyles()).toMatch(
      /\(pointer: coarse\) \{[^@]*\.attest-chat__image-remove \{\s*min-width: 44px;\s*min-height: 44px;/,
    );
  });
});
