import type { FileSystemEntry, FileSystemPort, FileSystemStat } from "@application/ports";
import { resolveInsideVaultFolder } from "@shared";

interface JournalEntry {
  path: string;
  restore: boolean;
}

const JOURNAL_BYTES = 8_000_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Stages page and index writes and restores their previous files after an interrupted commit. */
export class ChatWebFileTransaction {
  readonly files: FileSystemPort;
  private readonly pending: string;
  private readonly journal: string;
  private readonly changes = new Map<string, Uint8Array | null>();
  private staging = false;
  private recovered = false;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly onWarning: (error: unknown) => void,
  ) {
    this.pending = resolveInsideVaultFolder(folder, ".pending");
    this.journal = resolveInsideVaultFolder(this.pending, "journal.json");
    this.files = new Proxy(fileSystem, {
      get: (fs, key: keyof FileSystemPort) => {
        if (!this.staging) return fs[key].bind(fs);
        const method = (this as Partial<FileSystemPort>)[key];
        if (!method) throw new Error("Unstaged file operation.");
        return method.bind(this);
      },
    });
  }

  async recover(): Promise<void> {
    if (this.recovered) return;
    if (await this.fileSystem.exists(this.pending)) {
      const stat = await this.fileSystem.stat(this.journal);
      if (stat) {
        if (stat.kind !== "file" || stat.size > JOURNAL_BYTES) {
          invalidJournal();
        }
        await this.restore(this.parseJournal(await this.fileSystem.readText(this.journal)));
      }
      await this.clearJournal();
    }
    this.recovered = true;
  }

  async run<T>(
    run: () => Promise<T>,
    signal?: AbortSignal,
    cancelled?: () => boolean,
  ): Promise<T | undefined> {
    this.staging = true;
    try {
      const result = await run();
      if (cancelled?.()) return undefined;
      checkSignal(signal);
      await this.commit(signal);
      return result;
    } finally {
      this.staging = false;
      this.changes.clear();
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
    if (this.changes.has(path)) return decoder.decode(await this.readBinary(path));
    return this.fileSystem.readText(path);
  }

  async *readTextLines(path: string): AsyncIterable<string> {
    yield* (await this.readText(path)).trimEnd().split(/\r?\n/u);
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const change = this.changes.get(path);
    if (change === null) throw new Error("Staged file removed.");
    return change ?? this.fileSystem.readBinary(path);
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
    for (const entry of await this.list(path)) {
      if (entry.kind === "file") this.changes.set(entry.path, null);
      else await this.removeFolder(entry.path);
    }
  }

  private async commit(signal?: AbortSignal): Promise<void> {
    const entries: JournalEntry[] = [];
    try {
      for (const [absolute, data] of this.changes) {
        checkSignal(signal);
        const stat = await this.fileSystem.stat(absolute);
        if (!stat && data === null) continue;
        const path = absolute.slice(this.folder.length + 1);
        if (this.target(path) !== absolute || (stat && stat.kind !== "file")) {
          invalidJournal();
        }
        entries.push({ path, restore: Boolean(stat) });
      }
      if (!entries.length) return;
      const staging = resolveInsideVaultFolder(this.pending, "staged");
      const journal = JSON.stringify(entries);
      if (journal.length > JOURNAL_BYTES) invalidJournal();
      await this.fileSystem.writeText(staging, journal);
      await this.fileSystem.rename(staging, this.journal);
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
      try {
        await this.fileSystem.removeReplaceable(this.journal);
      } catch (error) {
        if (await this.fileSystem.exists(this.journal)) throw error;
        this.onWarning(error);
      }
    } catch (error) {
      this.recovered = false;
      await this.recover().catch(this.onWarning);
      throw error;
    }
    await this.clearJournal().catch((error: unknown) => {
      this.recovered = false;
      this.onWarning(error);
    });
  }

  private async restore(entries: readonly JournalEntry[]): Promise<void> {
    for (const [index, entry] of entries.entries()) {
      const target = this.target(entry.path);
      if (entry.restore) {
        const backup = this.backup(index);
        if (await this.fileSystem.exists(backup)) await this.fileSystem.rename(backup, target);
        else if (!(await this.fileSystem.exists(target))) {
          throw new Error("Missing chat file backup.");
        }
      } else {
        await this.fileSystem.removeReplaceable(target);
      }
    }
  }

  private parseJournal(text: string): JournalEntry[] {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) invalidJournal();
    const targets = new Set<string>();
    return value.map((entry: Partial<JournalEntry> | null) => {
      if (
        typeof entry?.path !== "string" ||
        typeof entry.restore !== "boolean" ||
        targets.has(entry.path)
      ) {
        invalidJournal();
      }
      this.target(entry.path);
      targets.add(entry.path);
      return { path: entry.path, restore: entry.restore };
    });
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
    return resolveInsideVaultFolder(this.pending, `${index}.bak`);
  }

  private async clearJournal(): Promise<void> {
    await this.fileSystem.removeReplaceable(this.journal);
    if (await this.fileSystem.exists(this.pending))
      await this.fileSystem.removeFolder(this.pending, { recursive: true });
  }
}

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
}

function invalidJournal(): never {
  throw new Error("Invalid chat journal.");
}
