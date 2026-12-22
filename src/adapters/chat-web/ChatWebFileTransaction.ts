import type { FileSystemEntry, FileSystemPort, FileSystemStat } from "@application/ports";
import { resolveInsideVaultFolder } from "@shared";
import { CHAT_WEB_VECTOR_FILE_BYTES, chatWebVectorFileLimit } from "./chatWebFileLimits";

interface JournalEntry {
  path: string;
  restore: boolean;
}

const JOURNAL_BYTES = 8_000_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export interface ChatWebTransactionQueue {
  pending: Promise<unknown>;
}

/** Stages page and index writes and restores their previous files after an interrupted commit. */
export class ChatWebFileTransaction {
  readonly files: FileSystemPort;
  private readonly pending: string;
  private readonly journal: string;
  private readonly vectorPrefix: string;
  private readonly changes = new Map<string, Uint8Array | null>();
  private readonly droppedFolders = new Set<string>();
  private staging = false;
  private recovered = false;
  private vectorReadBudget = 2 * CHAT_WEB_VECTOR_FILE_BYTES;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly onWarning: (error: unknown) => void,
    private readonly onUse: () => void,
    private readonly queue: ChatWebTransactionQueue,
  ) {
    this.pending = `${folder}/.pending`;
    this.journal = `${this.pending}/journal.json`;
    this.vectorPrefix = `${folder}/vectors/`;
    this.files = new Proxy(fileSystem, {
      get: (fs, key: keyof FileSystemPort) => {
        if (!this.staging && !key.startsWith("read")) return fs[key].bind(fs);
        const method = (this as Partial<FileSystemPort>)[key];
        if (!method) throw new Error("Unstaged file operation.");
        return method.bind(this);
      },
    });
  }

  enqueue<T>(
    run: () => T | Promise<T>,
    mode: "read" | "write" | "clear" | "copy" = "read",
    copy?: { destination?: ChatWebFileTransaction; signal?: AbortSignal },
  ): Promise<T> {
    const destination = copy?.destination;
    const ready = destination
      ? Promise.all([this.queue.pending, destination.queue.pending])
      : this.queue.pending;
    const result = ready.then(async () => {
      copy?.signal?.throwIfAborted();
      if (mode !== "clear") {
        this.onUse();
        if (mode === "copy") {
          if (await this.fileSystem.exists(this.journal)) {
            throw new Error("Chat web pages have an unfinished transaction.");
          }
        } else {
          await this.recover(mode === "write");
        }
      }
      return run();
    });
    this.queue.pending = result.catch(() => undefined);
    if (destination) destination.queue.pending = this.queue.pending;
    return result;
  }

  async recover(write: boolean): Promise<void> {
    if (!this.recovered) await this.finish(write, false);
  }

  async run(
    stage: () => Promise<boolean>,
    signal: AbortSignal,
    onChange?: () => void,
    beforeApply?: (files: FileSystemPort) => Promise<void>,
  ): Promise<boolean> {
    this.staging = true;
    try {
      if (!(await stage()) || signal.aborted) return false;
      await this.commit(signal, beforeApply);
      if (this.changes.size) onChange?.();
      this.staging = false;
      await this.removeDroppedFolders();
      return true;
    } finally {
      this.staging = false;
      this.changes.clear();
      this.droppedFolders.clear();
      this.vectorReadBudget = 2 * CHAT_WEB_VECTOR_FILE_BYTES;
    }
  }

  async exists(path: string): Promise<boolean> {
    return (await this.stat(path)) !== null;
  }

  async stat(path: string): Promise<FileSystemStat | null> {
    const change = this.changes.get(path);
    if (change === null) return null;
    if (change) return { kind: "file", size: change.byteLength, modifiedTime: 0 };
    const existing = await this.fileSystem.stat(path);
    if (existing) return existing;
    for (const [entry, data] of this.changes) {
      if (data && entry.startsWith(`${path}/`)) return { kind: "folder", size: 0, modifiedTime: 0 };
    }
    return null;
  }

  async list(path: string): Promise<FileSystemEntry[]> {
    const original = (await this.fileSystem.exists(path)) ? await this.fileSystem.list(path) : [];
    const entries = new Map(original.map((entry) => [entry.path, entry]));
    const prefix = `${path}/`;
    for (const [entry, data] of this.changes) {
      if (!entry.startsWith(prefix)) continue;
      const name = entry.slice(prefix.length).split("/", 1)[0];
      const child = prefix + name;
      if (data)
        entries.set(child, { path: child, name, kind: child === entry ? "file" : "folder" });
      else if (child === entry) entries.delete(child);
    }
    return [...entries.values()];
  }

  async readText(path: string): Promise<string> {
    return decoder.decode(await this.readBinary(path));
  }

  async *readTextLines(path: string): AsyncIterable<string> {
    yield* (await this.readText(path)).split(/\r?\n/u);
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const change = this.changes.get(path);
    if (change === null) throw new Error("Staged file removed.");
    if (change) return change;
    const limit = this.vectorLimit(path);
    if (limit === Infinity) return this.fileSystem.readBinary(path);
    const allowed = Math.min(limit, this.vectorReadBudget);
    const stat = await this.fileSystem.stat(path);
    if (stat?.kind !== "file" || stat.size > allowed) invalidVectorSize();
    const bytes = await this.fileSystem.readBinary(path);
    if (bytes.byteLength > allowed) invalidVectorSize();
    this.vectorReadBudget -= Math.max(stat.size, bytes.byteLength);
    return bytes;
  }

  async writeText(path: string, content: string): Promise<void> {
    this.changes.set(path, encoder.encode(content));
  }

  async writeBinary(path: string, data: Uint8Array): Promise<void> {
    this.changes.set(path, data);
  }

  async rename(from: string, to: string): Promise<void> {
    this.changes.set(to, await this.readBinary(from));
    this.changes.set(from, null);
  }

  async removeReplaceable(path: string): Promise<void> {
    this.changes.set(path, null);
  }

  async removeFolder(path: string): Promise<void> {
    this.droppedFolders.add(path);
    for (const entry of await this.list(path)) {
      if (entry.kind === "file") this.changes.set(entry.path, null);
      else await this.removeFolder(entry.path);
    }
  }

  private async removeDroppedFolders(): Promise<void> {
    for (const folder of [...this.droppedFolders].sort((a, b) => b.length - a.length)) {
      try {
        if (!(await this.fileSystem.exists(folder))) continue;
        if ((await this.fileSystem.list(folder)).length > 0) continue;
        await this.fileSystem.removeFolder(folder, { recursive: true });
      } catch (error) {
        this.onWarning(error);
      }
    }
  }

  private async commit(
    signal: AbortSignal,
    beforeApply?: (files: FileSystemPort) => Promise<void>,
  ): Promise<void> {
    const entries: JournalEntry[] = [];
    let applying = false;
    try {
      for (const [absolute, data] of this.changes) {
        checkSignal(signal);
        const stat = await this.fileSystem.stat(absolute);
        if (!stat && data === null) continue;
        const path = absolute.slice(this.folder.length + 1);
        if (this.target(path) !== absolute || (stat && stat.kind !== "file")) {
          invalidJournal();
        }
        if (data && data.byteLength > this.vectorLimit(absolute)) invalidVectorSize();
        entries.push({ path, restore: Boolean(stat) });
      }
      if (!entries.length) return;
      const staging = `${this.pending}/staged`;
      const journal = encoder.encode(JSON.stringify(entries));
      if (journal.length > JOURNAL_BYTES) invalidJournal();
      const publishJournal = async () => {
        await this.fileSystem.writeBinary(staging, journal);
        await this.fileSystem.rename(staging, this.journal);
      };
      await publishJournal();
      if (beforeApply) await beforeApply(this.fileSystem);
      applying = true;
      for (const [index, entry] of entries.entries()) {
        checkSignal(signal);
        const target = this.target(entry.path);
        if (entry.restore) await this.fileSystem.rename(target, this.backup(index));
        checkSignal(signal);
        const data = this.changes.get(target);
        if (data) {
          await this.fileSystem.writeBinary(staging, data);
          await this.fileSystem.rename(staging, target);
        } else {
          await this.fileSystem.removeReplaceable(target);
        }
      }
      checkSignal(signal);
      await this.unlinkJournal();
      if (signal.aborted) {
        await publishJournal();
        checkSignal(signal);
      }
    } catch (error) {
      this.recovered = false;
      const recovery = applying ? this.recover(false) : this.finish(false, true);
      await recovery.catch(() => undefined);
      throw error;
    }
    await this.finish(false, true);
  }

  private async restore(entries: readonly JournalEntry[]): Promise<void> {
    for (const [index, entry] of entries.entries()) {
      const target = this.target(entry.path);
      if (entry.restore) {
        const backup = this.backup(index);
        if (await this.fileSystem.exists(backup)) await this.fileSystem.rename(backup, target);
        else if (!(await this.fileSystem.exists(target))) invalidJournal();
      } else {
        await this.fileSystem.removeReplaceable(target);
      }
    }
  }

  private parseJournal(text: string): JournalEntry[] {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || !value.length) invalidJournal();
    const entries = value as Array<Partial<JournalEntry> | null>;
    const targets = new Set<string>();
    for (const entry of entries) {
      if (
        typeof entry?.path !== "string" ||
        typeof entry.restore !== "boolean" ||
        targets.has(entry.path)
      ) {
        invalidJournal();
      }
      this.target(entry.path);
      targets.add(entry.path);
    }
    return entries as JournalEntry[];
  }

  private target(path: string): string {
    if (
      path !== "pages.json" &&
      !/^pages\/[0-9a-f]*\.txt$/u.test(path) &&
      !path.startsWith("vectors/")
    ) {
      invalidJournal();
    }
    const target = resolveInsideVaultFolder(this.folder, path);
    if (target !== `${this.folder}/${path}`) invalidJournal();
    return target;
  }

  private backup(index: number): string {
    return `${this.pending}/${index}.bak`;
  }

  private vectorLimit(path: string): number {
    if (!path.startsWith(this.vectorPrefix)) return Infinity;
    return chatWebVectorFileLimit(path.slice(this.vectorPrefix.length));
  }

  private async unlinkJournal(): Promise<void> {
    try {
      await this.fileSystem.removeReplaceable(this.journal);
    } catch (error) {
      if (await this.fileSystem.exists(this.journal)) throw error;
      this.onWarning(error);
    }
  }

  private async finish(write: boolean, consistent: boolean): Promise<void> {
    this.recovered = false;
    try {
      const stat = !consistent && (await this.fileSystem.stat(this.journal));
      if (stat) {
        if (stat.kind !== "file" || stat.size > JOURNAL_BYTES) invalidJournal();
        await this.restore(this.parseJournal(await this.fileSystem.readText(this.journal)));
        consistent = true;
        await this.unlinkJournal();
      }
      consistent = true;
      if (await this.fileSystem.exists(this.pending))
        await this.fileSystem.removeFolder(this.pending, { recursive: true });
      this.recovered = true;
    } catch (cause) {
      const error = consistent ? cause : new Error("Chat web page recovery failed.");
      this.onWarning(error);
      if (!consistent || write) throw error;
    }
  }
}

function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
}

function invalidJournal(): never {
  throw new Error("Invalid chat journal.");
}

function invalidVectorSize(): never {
  throw new Error("Invalid chat vector file size.");
}
