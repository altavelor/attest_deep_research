import { isImageFile, droppedFiles } from "../context/DiskFilesView";

export interface ComposerImageInputOptions {
  textareaEl: HTMLTextAreaElement;
  panelEl: HTMLElement;
  signal: AbortSignal;
  supportsImages(): boolean;
  /** False while the composer takes no input, as during a run. */
  isAccepting(): boolean;
  onAddImages(files: readonly File[]): void;
  onAddFiles(files: readonly File[]): void;
  onFolderRefused(): void;
}

function carriesFiles(transfer: DataTransfer | null): boolean {
  return Array.from(transfer?.types ?? []).includes("Files");
}

/**
 * Takes pictures pasted into the question and files dropped on the composer. Text paste and drags
 * without files are left to the browser.
 */
export function listenForComposerFiles(options: ComposerImageInputOptions): void {
  const { textareaEl, panelEl, signal } = options;
  textareaEl.addEventListener(
    "paste",
    (event) => {
      const clipboard = event.clipboardData;
      const images = Array.from(clipboard?.files ?? []).filter(isImageFile);
      if (images.length === 0) return;
      if (!options.supportsImages() && clipboard?.getData("text/plain")) return;
      options.onAddImages(images);
    },
    { signal },
  );
  panelEl.addEventListener(
    "dragover",
    (event) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
    },
    { signal },
  );
  panelEl.addEventListener(
    "drop",
    (event) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!options.isAccepting()) return;
      const { files, hasFolder } = droppedFiles(event.dataTransfer);
      if (hasFolder) options.onFolderRefused();
      const images = files.filter(isImageFile);
      const others = files.filter((file) => !isImageFile(file));
      if (images.length > 0) options.onAddImages(images);
      if (others.length > 0) options.onAddFiles(others);
    },
    { signal },
  );
}
