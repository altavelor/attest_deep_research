import { describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import type { AttachedFileStore } from "@application/ports";
import { AttachedFilesController } from "@apps/obsidian/ui/chat/context/AttachedFilesController";

function setup(sent: string[] = [], refusedName = "") {
  const store = {
    save: vi.fn(async (...args: unknown[]) => args[2] !== refusedName),
    read: vi.fn(),
    list: vi.fn(async () => []),
    remove: vi.fn(async () => undefined),
  };
  const notify = vi.fn();
  const controller = new AttachedFilesController({
    store: store as AttachedFileStore,
    getOwner: () => ({ kind: "chat", id: "chat-1" }),
    getSentPaths: () => new Set(sent),
    platformMaxBytes: 1024,
    t: createTranslator("en").t,
    notify,
  });
  return { store, notify, controller };
}

const file = (name: string, content: string): File => new File([content], name);

describe("AttachedFilesController", () => {
  it("saves the files in order under random ids and keeps the earlier ones after a refused save", async () => {
    const { store, notify, controller } = setup([], "b.md");

    const result = await controller.addFiles([file("a.md", "1"), file("b.md", "22")]);

    expect(store.save.mock.calls.map((call) => call[2])).toEqual(["a.md", "b.md"]);
    const id = store.save.mock.calls[0][1] as string;
    expect(store.save.mock.calls[1][1]).not.toBe(id);
    expect(result.paths).toEqual([`attest-file:${id}/a.md`]);
    expect(result.refused).toEqual([
      {
        name: "b.md",
        reason:
          "The file was not saved: the file storage of this chat is full or cannot be written.",
      },
    ]);
    expect(notify).toHaveBeenCalledExactlyOnceWith(`b.md: ${result.refused[0].reason}`);

    await controller.addFiles(Array.from({ length: 11 }, (_, index) => file(`${index}.exe`, "1")));
    const lines = (notify.mock.calls[1][0] as string).split("\n");
    expect(lines).toHaveLength(11);
    expect(lines.at(-1)).toBe("1 more files were not added.");
  });

  it("deletes the copy of an unsent file and keeps one a sent message names", async () => {
    const { store, controller } = setup(["attest-file:sent/a.md"]);

    await controller.release("attest-file:sent/a.md");
    await controller.release("Notes/a.md");
    expect(store.remove).not.toHaveBeenCalled();

    await controller.release("attest-file:unsent/a.md");
    expect(store.remove).toHaveBeenCalledExactlyOnceWith({ kind: "chat", id: "chat-1" }, "unsent");
  });
});
