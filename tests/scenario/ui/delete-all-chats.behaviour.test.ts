// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { toUserMessage } from "@core/errors";
import type { DeleteAllChatsResult } from "@application/use-cases/chat";
import { DeleteAllChatsController } from "@apps/obsidian/ui/settings/DeleteAllChatsController";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { deferred } from "../../support/subAgentSessions";

beforeEach(installObsidianDomHelpers);
afterEach(resetDom);

function harness(deleteAll: () => Promise<DeleteAllChatsResult>) {
  const notify = vi.fn();
  const afterDelete = vi.fn(async () => {});
  const controller = new DeleteAllChatsController({
    app: new App() as unknown as ObsidianApp,
    t: createTranslator("en").t,
    getDirection: () => "ltr",
    deleteAll: vi.fn(deleteAll),
    afterDelete,
    notify,
  });
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === label,
    )!;
  return { controller, notify, afterDelete, button };
}

describe("delete all chats", () => {
  it("deletes nothing on cancel and reports the count after the confirmation", async () => {
    const deleteAll = vi.fn(async () => ({ deleted: 3, kept: 0, failed: 0, pagesKept: 0 }));
    const { controller, notify, afterDelete, button } = harness(deleteAll);

    controller.request();
    expect(document.body.textContent).toContain("Delete all chats?");
    button("Cancel").click();
    expect(deleteAll).not.toHaveBeenCalled();

    controller.request();
    button("Delete").click();
    await settle();

    expect(deleteAll).toHaveBeenCalledOnce();
    expect(afterDelete).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledExactlyOnceWith("Deleted chats: 3.");
  });

  it("reports chats that were kept or failed and storage errors", async () => {
    const failure = new Error("Vault is read-only.");
    const results: Array<DeleteAllChatsResult | Error> = [
      { deleted: 1, kept: 1, failed: 1, pagesKept: 2 },
      failure,
    ];
    const { controller, notify, button } = harness(async () => {
      const next = results.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });

    controller.request();
    button("Delete").click();
    await settle();
    controller.request();
    button("Delete").click();
    await settle();

    expect(notify.mock.calls.map(([message]) => message)).toEqual([
      "Deleted chats: 1. Not deleted: 2 (running or could not be removed). Saved web pages of 2 deleted chats could not be removed. Run Delete again to retry.",
      toUserMessage(failure),
    ]);
  });

  it("ignores a new request while a deletion is running", async () => {
    const pending = deferred<DeleteAllChatsResult>();
    const { controller, notify, button } = harness(() => pending.promise);

    controller.request();
    button("Delete").click();
    const dialogs = document.querySelectorAll("button").length;
    controller.request();

    expect(document.querySelectorAll("button").length).toBe(dialogs);
    pending.resolve({ deleted: 0, kept: 0, failed: 0, pagesKept: 0 });
    await settle();
    expect(notify).toHaveBeenCalledOnce();
  });
});
