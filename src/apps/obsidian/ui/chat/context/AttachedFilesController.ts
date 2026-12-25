import type { Translate } from "@adapters/i18n";
import type { AttachedFileStore, ChatImageOwner } from "@application/ports";
import {
  attachedFilePath,
  MAX_DISK_FILES_PER_REQUEST,
  parseAttachedFilePath,
  safeAttachedName,
  shownFileName,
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

const LISTED_REFUSALS = 10;

/** Copies the files a user chose into the chat's storage and releases those nothing refers to. */
export class AttachedFilesController {
  constructor(private readonly options: AttachedFilesControllerOptions) {}

  /** Takes the files one by one; the refused ones are reported together and the others stay. */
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
      result.refused.push({ name: shownFileName(file.name), reason: outcome.reason });
    }
    this.report(result.refused);
    return result;
  }

  private report(refused: AddedFiles["refused"]): void {
    if (refused.length === 0) return;
    const lines = refused.slice(0, LISTED_REFUSALS).map(({ name, reason }) => `${name}: ${reason}`);
    const more = refused.length - lines.length;
    if (more > 0) lines.push(this.options.t("chat.files.moreRefused", { count: more }));
    this.options.notify(lines.join("\n"));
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
