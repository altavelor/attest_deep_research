import { isImageFile, transferredFiles } from "../context/DiskFilesView";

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

function addFiles(
  options: ComposerImageInputOptions,
  files: readonly File[],
  hasText = false,
): void {
  const images = files.filter(isImageFile);
  const documents = files.filter((file) => !isImageFile(file));
  if (images.length > 0 && (!hasText || options.supportsImages())) options.onAddImages(images);
  if (documents.length > 0) options.onAddFiles(documents);
}

/** Takes files pasted into the question or dropped on the composer, preserving native text paste. */
export function listenForComposerFiles(options: ComposerImageInputOptions): void {
  const { textareaEl, panelEl, signal } = options;
  textareaEl.addEventListener(
    "paste",
    (event) => {
      if (!options.isAccepting()) return;
      const clipboard = event.clipboardData;
      const { files, hasFolder } = transferredFiles(clipboard);
      if (files.length === 0 && !hasFolder) return;
      const hasText = Boolean(clipboard?.getData("text/plain"));
      if (!hasText) event.preventDefault();
      if (hasFolder) options.onFolderRefused();
      addFiles(options, files, hasText);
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
      const { files, hasFolder } = transferredFiles(event.dataTransfer);
      if (hasFolder) options.onFolderRefused();
      addFiles(options, files);
    },
    { signal },
  );
}
