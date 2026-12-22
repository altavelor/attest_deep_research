// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App as ObsidianApp, TFile as ObsidianTFile } from "obsidian";

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { createTranslator } from "@adapters/i18n";
import {
  AddToRequestModal,
  type AddToRequestOptions,
} from "@apps/obsidian/ui/chat/context/AddToRequestModal";
import { renderAttachedContext } from "@apps/obsidian/ui/chat/ChatComposer";
import { RequestAttachments } from "@apps/obsidian/ui/chat/context/requestAttachments";
import { createTestSessionManager } from "../../support/chatSessions";
import { settle } from "../../support/async";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { MemoryFileSystem } from "../../support/memoryFileSystem";
import { App, takeNotices, TFile } from "../../support/obsidian";

const t = createTranslator("en").t;

function diskFile(name: string, content = "text", size?: number): File {
  const file = new File([content], name);
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
}

function openModal(overrides: Partial<AddToRequestOptions> = {}) {
  const onSubmit = vi.fn();
  const modal = new AddToRequestModal(new App() as unknown as ObsidianApp, {
    files: [new TFile("note.md") as unknown as ObsidianTFile],
    selectedPaths: [],
    diskFiles: [],
    images: { allowed: false, reason: "Images cannot be added yet." },
    t,
    onSubmit,
    ...overrides,
  });
  modal.open();
  return { modal, onSubmit };
}

function choose(root: HTMLElement, files: File[]): void {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change"));
}

function rows(root: HTMLElement): string[] {
  return [...root.querySelectorAll(".attest-add-to-request__row")].map((row) =>
    [...row.querySelectorAll("span")].map((span) => span.textContent).join(" | "),
  );
}

function submit(root: HTMLElement): void {
  root.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
}

describe("AddToRequestModal", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("submits both tabs, drops an unchecked attached file and lists an image as not added", () => {
    const { modal, onSubmit } = openModal({
      selectedPaths: ["note.md"],
      diskFiles: [{ id: "one", name: "old.pdf", bytes: 2048 }],
    });
    const tabs = [...modal.contentEl.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const panels = [...modal.contentEl.querySelectorAll('[role="tabpanel"]')];
    const hidden = () => panels.map((panel) => panel.classList.contains("is-hidden"));

    expect(tabs.map((tab) => tab.textContent)).toEqual(["Vault", "This computer"]);
    expect(hidden()).toEqual([false, true]);
    tabs[1].click();
    expect(hidden()).toEqual([true, false]);

    const kept = diskFile("new.md", "abc");
    const removed = diskFile("gone.md");
    choose(modal.contentEl, [kept, removed, diskFile("photo.PNG", "x")]);
    modal.contentEl.querySelector<HTMLButtonElement>('[aria-label="Remove gone.md"]')!.click();
    expect(rows(modal.contentEl)).toEqual([
      "old.pdf | 2 KB",
      "new.md | 1 KB",
      "photo.PNG | 1 KB | Not added: Images cannot be added yet.",
    ]);
    const attached = modal.contentEl.querySelector<HTMLInputElement>(
      '.attest-add-to-request__row input[type="checkbox"]',
    )!;
    attached.checked = false;
    attached.dispatchEvent(new Event("change"));
    submit(modal.contentEl);

    expect(onSubmit).toHaveBeenCalledWith({
      vaultPaths: ["note.md"],
      diskFiles: [kept],
      images: [],
      dropDiskFiles: ["attest-file:one/old.pdf"],
    });
  });

  it("takes the files of a drop and refuses a dropped folder with a message", () => {
    const { modal, onSubmit } = openModal();
    const file = diskFile("dropped.txt");
    const item = (isDirectory: boolean, dropped: File | null) => ({
      kind: "file",
      webkitGetAsEntry: () => ({ isDirectory }),
      getAsFile: () => dropped,
    });
    const drop = new Event("drop", { cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { items: [item(true, diskFile("folder.md")), item(false, file)] },
    });

    modal.contentEl.querySelector(".attest-add-to-request__drop")!.dispatchEvent(drop);

    expect(drop.defaultPrevented).toBe(true);
    expect(modal.contentEl.querySelector('[role="status"]')?.textContent).toBe(
      "Folders cannot be added. Choose files instead.",
    );
    submit(modal.contentEl);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ diskFiles: [file] }));
  });

  it("attaches copies of chosen files to the request, refuses with messages and releases a removed chip", async () => {
    const fileSystem = new MemoryFileSystem();
    const store = new FileAttachedFileStore({ fileSystem });
    const { manager } = createTestSessionManager();
    const { sessionId } = manager.createSession({
      chatModelProfileId: "model",
      searchMode: "indexOnly",
    });
    const app = new App();
    app.vault.setFiles([new TFile("note.md")]);
    const onChanged = vi.fn();
    const attachments = new RequestAttachments({
      app: app as unknown as ObsidianApp,
      t,
      getDirection: () => "ltr",
      isMobile: true,
      store,
      sessions: manager,
      onChanged,
    });
    const paths = () => manager.getSession(sessionId)!.attachedContextPaths;
    const storedNames = async () =>
      (await store.list({ kind: "pending", sessionId })).map((ref) => ref.name).sort();

    await attachments.open(sessionId);
    const eleven = Array.from({ length: 11 }, (_, index) => diskFile(`f${index}.md`));
    choose(document.body, [
      diskFile("to\u202eol.exe"),
      diskFile("huge.pdf", "x", 16 * 1024 * 1024 + 1),
      ...eleven,
    ]);
    submit(document.body);
    await settle();

    expect(paths()).toHaveLength(10);
    expect(takeNotices().map((notice) => notice.message)).toEqual([
      [
        "to_ol.exe: This file type is not supported.",
        "huge.pdf: The file is larger than 16 MB.",
        "f10.md: A request takes at most 10 files from this computer.",
      ].join("\n"),
    ]);
    expect(onChanged).toHaveBeenLastCalledWith(sessionId);
    const chips = document.body.createDiv();
    renderAttachedContext(chips, paths().slice(0, 1), () => {}, t);
    const chip = chips.querySelector(".attest-chat__attachment")!;
    expect(chip.getAttribute("title")).toBe("f0.md");
    expect(chip.querySelector('[data-icon="monitor"]')).not.toBeNull();
    expect(chips.querySelector("button")?.getAttribute("aria-label")).toBe("Remove f0.md");

    attachments.remove(sessionId, paths()[0]);
    await settle();
    expect(paths()).toHaveLength(9);
    expect(await storedNames()).toHaveLength(9);

    await attachments.open(sessionId);
    const box = document.body.querySelector<HTMLInputElement>(
      '.attest-add-to-request__row input[type="checkbox"]',
    )!;
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    submit(document.body);
    await settle();
    expect(paths()).toHaveLength(8);
    expect(await storedNames()).toHaveLength(8);
  });
});
