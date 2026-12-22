import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { attachedFilePath, safeAttachedName, type AttachedFileRef } from "@core/chat/attachedFile";
import { formatFileSize } from "./fileSize";

export interface DiskFilesOptions {
  attached: readonly AttachedFileRef[];
  images: { allowed: boolean; reason: string };
  t: Translate;
  onDrop(paths: string[]): void;
}

export interface DiskFiles {
  files(): File[];
  dispose(): void;
}

const ACCEPTED_EXTENSIONS = ".md,.pdf,.txt,.docx,.epub,.fb2";
const IMAGE_NAME = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif|svg|tiff?)$/i;
const SHOWN_NAME_CHARS = 120;

/** Tells an image chosen in the window from a document. */
export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_NAME.test(file.name);
}

/**
 * The tab of files from this computer: a drop zone and a chooser, the files already attached to
 * the request, which can be unchecked, and the newly chosen ones, which can be removed. Only
 * `File` objects are taken, so no disk path is read or kept.
 */
export function renderDiskFiles(container: HTMLElement, options: DiskFilesOptions): DiskFiles {
  const { t } = options;
  const chosen: File[] = [];
  const notAdded: File[] = [];
  const dropped = new Set<string>();

  const zone = container.createDiv({ cls: "attest-add-to-request__drop" });
  const choose = zone.createEl("button", {
    text: t("chat.files.choose"),
    attr: { type: "button" },
  });
  zone.createSpan({ cls: "attest-add-to-request__hint", text: t("chat.files.drop") });
  const input = container.createEl("input", {
    cls: "attest-add-to-request__input is-hidden",
    attr: { type: "file", multiple: "", accept: ACCEPTED_EXTENSIONS, tabindex: "-1" },
  });
  const status = container.createDiv({
    cls: "attest-add-to-request__status",
    attr: { role: "status" },
  });
  const list = container.createDiv({ cls: "attest-add-to-request__list" });
  container.createDiv({ cls: "attest-add-to-request__rule", text: t("chat.files.rule") });

  const render = (): void => {
    list.empty();
    for (const ref of options.attached) renderAttached(ref);
    for (const file of chosen) renderChosen(file);
    for (const file of notAdded) renderNotAdded(file);
    if (list.childElementCount === 0) {
      list.createDiv({ cls: "attest-add-to-request__empty", text: t("chat.files.empty") });
    }
  };
  const shownName = (file: File): string =>
    safeAttachedName(file.name) ?? file.name.slice(0, SHOWN_NAME_CHARS);
  const renderText = (row: HTMLElement, name: string, bytes: number): void => {
    row.createSpan({
      cls: "attest-add-to-request__name",
      text: name,
      attr: { title: name, dir: "auto" },
    });
    row.createSpan({ cls: "attest-add-to-request__size", text: formatFileSize(bytes, t) });
  };
  const renderRemove = (row: HTMLElement, name: string, remove: () => void): void => {
    const label = t("chat.files.remove", { name });
    const button = row.createEl("button", {
      cls: "attest-add-to-request__remove",
      attr: { type: "button", "aria-label": label, title: label },
    });
    setIcon(button, "x");
    button.addEventListener("click", () => {
      remove();
      render();
    });
  };
  const renderAttached = (ref: AttachedFileRef): void => {
    const path = attachedFilePath(ref);
    const row = list.createEl("label", { cls: "attest-add-to-request__row" });
    const checkbox = row.createEl("input", { attr: { type: "checkbox" } });
    checkbox.checked = !dropped.has(path);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) dropped.delete(path);
      else dropped.add(path);
      options.onDrop([...dropped]);
    });
    renderText(row, ref.name, ref.bytes);
  };
  const renderChosen = (file: File): void => {
    const row = list.createDiv({ cls: "attest-add-to-request__row" });
    const name = shownName(file);
    renderText(row, name, file.size);
    renderRemove(row, name, () => chosen.splice(chosen.indexOf(file), 1));
  };
  const renderNotAdded = (file: File): void => {
    const row = list.createDiv({
      cls: "attest-add-to-request__row attest-add-to-request__row--refused",
    });
    const name = shownName(file);
    renderText(row, name, file.size);
    row.createSpan({
      cls: "attest-add-to-request__reason",
      text: t("chat.files.notAdded", { reason: options.images.reason }),
    });
    renderRemove(row, name, () => notAdded.splice(notAdded.indexOf(file), 1));
  };
  const take = (files: Iterable<File>): void => {
    for (const file of files) {
      (isImageFile(file) && !options.images.allowed ? notAdded : chosen).push(file);
    }
    render();
  };

  choose.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    status.setText("");
    take(Array.from(input.files ?? []));
    input.value = "";
  });
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    zone.addClass("is-dragging");
  });
  zone.addEventListener("dragleave", () => zone.removeClass("is-dragging"));
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    zone.removeClass("is-dragging");
    const { files, hasFolder } = droppedFiles(event.dataTransfer);
    status.setText(hasFolder ? t("chat.files.folderRefused") : "");
    take(files);
  });
  render();

  return {
    files: () => [...chosen],
    dispose: () => {
      chosen.length = 0;
      notAdded.length = 0;
      container.empty();
    },
  };
}

/** The files of a drop; a folder is told apart from a file and left out. */
function droppedFiles(transfer: DataTransfer | null): { files: File[]; hasFolder: boolean } {
  const items = Array.from(transfer?.items ?? []).filter((item) => item.kind === "file");
  if (items.length === 0) return { files: Array.from(transfer?.files ?? []), hasFolder: false };
  const files: File[] = [];
  let hasFolder = false;
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory === true) {
      hasFolder = true;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, hasFolder };
}
