// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { imageFile, openImageChat } from "../../support/chatImagesView";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { trackObjectUrls, type ObjectUrlTracker } from "../../support/objectUrls";
import { takeNotices } from "../../support/obsidian";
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

/** A chat that already has a question, with what a user does to its pictures. */
async function openSentChat() {
  const chat = await openImageChat();
  await chat.send("Before the pictures");
  chat.research.end(0);
  await settle();

  const ids = new Map<string, string>();
  const stored = (name: string) =>
    chat.storedImages().filter((path) => path.endsWith(`/${ids.get(name)}.png`)).length;
  const paste = async (name: string) => {
    const before = chat.storedImages();
    await chat.paste([imageFile(name)]);
    const added = chat.storedImages().find((path) => !before.includes(path))!;
    ids.set(name, added.slice(added.lastIndexOf("/") + 1, -".png".length));
  };
  const remove = async (name: string) => {
    chat.one<HTMLButtonElement>(`[aria-label="Remove ${name}"]`).click();
    await settle();
  };
  const holdSave = () => {
    const saving = deferred<void>();
    vi.spyOn(chat.manager, "save").mockImplementationOnce(() => saving.promise);
    return saving;
  };

  return { chat, stored, paste, remove, holdSave };
}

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
    await chat.view.onClose();
    expect(urls.live()).toEqual([]);
  });

  it("restores a rolled-back picture to its chat alongside the current draft and pictures", async () => {
    const { chat, stored, paste, remove } = await openSentChat();
    await paste("original.png");
    await chat.send("Look at this again");
    const [original] = chat.research.requests[1]!.attachments!;
    chat.research.end(1);
    await settle();

    await chat.paste([imageFile("one.png"), imageFile("two.png"), imageFile("three.png")]);
    chat.one<HTMLButtonElement>(".attest-chat__message-rollback").click();
    await settle();

    const entered = deferred<void>();
    const released = deferred<void>();
    const commit = chat.repository.commitChatDocument.bind(chat.repository);
    vi.spyOn(chat.repository, "commitChatDocument").mockImplementationOnce(async (change) => {
      entered.resolve();
      await released.promise;
      return commit(change);
    });
    chat.one<HTMLButtonElement>("button.mod-warning", document.body).click();
    await entered.promise;
    await paste("four.png");
    chat.textarea().value = "Also check the labels";
    chat.textarea().dispatchEvent(new Event("input"));
    chat.one<HTMLButtonElement>('[aria-label="New chat"]').click();
    released.resolve();
    await settle();

    expect([chat.pending(), chat.textarea().value, chat.sent()]).toEqual([[], "", []]);
    chat.one<HTMLButtonElement>(".attest-chat__saved-open").click();
    await settle();
    expect(chat.sent()).toEqual([]);
    expect(chat.textarea().value).toBe("Look at this again\n\nAlso check the labels");
    expect(chat.pending()).toEqual(["original.png", "one.png", "two.png", "three.png", "four.png"]);
    expect(chat.one('[aria-label="original.png"] img').getAttribute("src")).toMatch(/^blob:/);
    expect(stored("original.png")).toBe(1);

    takeNotices();
    await chat.send(chat.textarea().value);
    expect(chat.research.requests).toHaveLength(2);
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      "A question takes at most 4 images.",
    ]);
    await remove("four.png");
    expect(stored("four.png")).toBe(0);
    await chat.send(chat.textarea().value);
    expect(chat.research.requests[2]!.attachments).toEqual([
      original,
      expect.objectContaining({ name: "one.png" }),
      expect.objectContaining({ name: "two.png" }),
      expect.objectContaining({ name: "three.png" }),
    ]);
    expect(chat.pending()).toEqual([]);
    await chat.view.onClose();
  });

  it("keeps the file of a picture removed while its question is being sent", async () => {
    const { chat, stored, paste, remove, holdSave } = await openSentChat();

    await paste("raced.png");
    const saving = holdSave();
    await chat.send("Removed while being sent?");
    await remove("raced.png");
    await paste("later.png");
    saving.resolve();
    await settle();
    expect(chat.research.requests[1]!.attachments).toMatchObject([{ name: "raced.png" }]);
    expect(stored("raced.png")).toBe(1);
    expect(chat.pending()).toEqual(["later.png"]);

    const kept = chat.storedImages();
    await chat.drop([imageFile("during.png")]);
    await chat.paste([imageFile("while-running.png"), new File(["text"], "while-running.md")]);
    expect([chat.pending(), chat.storedImages()]).toEqual([["later.png"], kept]);
    expect(chat.manager.listSessions()[0]?.attachedContextPaths).toEqual([]);
    chat.research.end(1);
    await settle();

    await chat.view.onClose();
    expect(urls.live()).toEqual([]);
  });

  it("deletes a restored source picture while its independent fork is sending it", async () => {
    const { chat, paste, remove, holdSave } = await openSentChat();
    await paste("shared-id.png");
    await chat.send("A picture copied into both chats");
    chat.research.end(1);
    await settle();
    const source = (await chat.repository.listChats())[0]!;
    chat.one<HTMLButtonElement>(".attest-chat__message-fork").click();
    await settle();
    const fork = (await chat.repository.listChats()).find(({ id }) => id !== source.id)!;
    const rollback = async () => {
      chat.one<HTMLButtonElement>(".attest-chat__message-rollback").click();
      await settle();
      chat.one<HTMLButtonElement>("button.mod-warning", document.body).click();
      await settle();
    };
    const open = async (title: string) => {
      chat.one<HTMLButtonElement>('[aria-label^="Chats history"]').click();
      await settle();
      const row = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>(".attest-chat__saved-open"),
      ).find((button) => button.querySelector(".attest-chat__saved-title")?.textContent === title);
      row!.click();
      await settle();
    };
    await rollback();
    await open(source.title);
    await rollback();
    await open(fork.title);
    const saving = holdSave();
    await chat.send("Resending only in the fork");
    await open(source.title);
    await remove("shared-id.png");
    expect(chat.storedImages()).toEqual([expect.stringContaining(`/${fork.id}/`)]);
    saving.resolve();
    await settle();
    chat.research.end(2);
    await settle();
    await chat.view.onClose();
  });

  it("deletes a picture removed during a send that did not start, and keeps the others", async () => {
    const { chat, stored, paste, remove, holdSave } = await openSentChat();
    await paste("later.png");
    await paste("stays.png");

    const saving = holdSave();
    vi.spyOn(chat.manager, "start").mockResolvedValueOnce({ started: false });
    await chat.send("Never started");
    await remove("later.png");
    expect(stored("later.png")).toBe(1);
    saving.resolve();
    await settle();
    expect(stored("later.png")).toBe(0);
    expect(stored("stays.png")).toBe(1);

    await chat.view.onClose();
  });
});
