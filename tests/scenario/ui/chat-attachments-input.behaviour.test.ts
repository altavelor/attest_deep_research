// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { imageFile, openImageChat } from "../../support/chatImagesView";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { trackObjectUrls, type ObjectUrlTracker } from "../../support/objectUrls";
import { takeNotices } from "../../support/obsidian";
import { readStyles } from "../../support/readStyles";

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
  it("takes them from paste, drop and the add window, leaves text alone and releases what is removed", async () => {
    const chat = await openImageChat();

    const text = await chat.paste([], "just text");
    expect([text.defaultPrevented, chat.pending()]).toEqual([false, []]);
    const pasted = await chat.paste([imageFile("shot.png")]);
    expect(pasted.defaultPrevented).toBe(false);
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

    await chat.view.onClose();
    expect(urls.live()).toEqual([]);
    expect(readStyles()).toMatch(
      /\(pointer: coarse\) \{[^@]*\.attest-chat__image-remove \{\s*min-width: 44px;\s*min-height: 44px;/,
    );
  });
});
