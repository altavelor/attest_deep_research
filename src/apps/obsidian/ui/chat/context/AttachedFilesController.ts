import type { Translate } from "@adapters/i18n";
import type { AttachedFileStore, ChatImageOwner } from "@application/ports";
import {
  attachedFilePath,
  MAX_DISK_FILES_PER_REQUEST,
  parseAttachedFilePath,
  safeAttachedName,
  type AttachedFileRef,
} from "@core/chat/attachedFile";
import { isSupportedDiskFileName } from "@shared";
import { formatFileSize } from "./fileSize";

export interface AttachedFilesControllerOptions {
  store: AttachedFileStore;
  getOwner(): ChatImageOwner;
  getSentPaths(): ReadonlySet<string>;
  /** The paths already attached to the request, which count against its limit. */
  getAttachedPaths?(): readonly string[];
  platformMaxBytes: number;
  t: Translate;
  notify(message: string): void;
}

export interface AddedFiles {
  paths: string[];
  refused: Array<{ name: string; reason: string }>;
}

const SHOWN_NAME_CHARS = 120;

/** Copies the files a user chose into the chat's storage and releases those nothing refers to. */
export class AttachedFilesController {
  constructor(private readonly options: AttachedFilesControllerOptions) {}

  /** Takes the files one by one; a refused file is reported and the others stay. */
  async addFiles(files: readonly File[]): Promise<AddedFiles> {
    const result: AddedFiles = { paths: [], refused: [] };
    const attached = (this.options.getAttachedPaths?.() ?? []).filter(
      (path) => parseAttachedFilePath(path) !== undefined,
    ).length;
    for (const file of files) {
      const outcome = await this.add(file, attached + result.paths.length);
      if ("path" in outcome) {
        result.paths.push(outcome.path);
        continue;
      }
      const name = safeAttachedName(file.name) ?? file.name.slice(0, SHOWN_NAME_CHARS);
      result.refused.push({ name, reason: outcome.reason });
      this.options.notify(`${name}: ${outcome.reason}`);
    }
    return result;
  }

  /** Deletes the copy of an unsent file; a file a sent message names stays with the chat. */
  async release(path: string): Promise<void> {
    const parsed = parseAttachedFilePath(path);
    if (!parsed || this.options.getSentPaths().has(path)) return;
    await this.options.store.remove(this.options.getOwner(), parsed.id);
  }

  refs(): Promise<AttachedFileRef[]> {
    return this.options.store.list(this.options.getOwner());
  }

  private async add(file: File, attached: number): Promise<{ path: string } | { reason: string }> {
    const { t, platformMaxBytes } = this.options;
    const tooLarge = {
      reason: t("chat.files.tooLarge", { size: formatFileSize(platformMaxBytes, t) }),
    };
    const name = safeAttachedName(file.name);
    if (name === undefined || !isSupportedDiskFileName(name)) {
      return { reason: t("chat.files.unsupported") };
    }
    if (file.size > platformMaxBytes) return tooLarge;
    if (attached >= MAX_DISK_FILES_PER_REQUEST) {
      return { reason: t("chat.files.tooMany", { count: MAX_DISK_FILES_PER_REQUEST }) };
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return { reason: t("chat.files.readFailed") };
    }
    if (bytes.byteLength > platformMaxBytes) return tooLarge;
    const ref = { id: crypto.randomUUID(), name };
    const saved = await this.options.store
      .save(this.options.getOwner(), ref.id, name, bytes)
      .catch(() => false);
    return saved ? { path: attachedFilePath(ref) } : { reason: t("chat.files.quota") };
  }
}
