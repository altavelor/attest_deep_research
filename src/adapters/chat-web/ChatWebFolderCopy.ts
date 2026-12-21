import type { FileSystemEntry, FileSystemPort } from "@application/ports";
import { resolveInsideVaultFolder } from "@shared";
import type { ChatWebFileTransaction } from "./ChatWebFileTransaction";

interface CopyHooks {
  creating?: () => void;
  onWarning?: (error: unknown) => void;
}

type CopiedEntry = Pick<FileSystemEntry, "path" | "kind">;

export async function copyChatWebFolder(
  fileSystem: FileSystemPort,
  from: string,
  to: string,
  hooks?: CopyHooks,
): Promise<number> {
  const hasSource = await fileSystem.exists(from);
  await requireMissing(fileSystem, to);
  if (!hasSource) return 0;
  const entries = await fileSystem.list(from);
  await requireMissing(fileSystem, to);
  hooks?.creating?.();
  await fileSystem.createFolder(to);
  const owned: CopiedEntry[] = [{ path: to, kind: "folder" }];
  try {
    return await copyFolderEntries(fileSystem, from, to, entries, owned);
  } catch (error) {
    await removeCopiedEntries(fileSystem, owned, hooks?.onWarning);
    throw error;
  }
}

export function copyChatWebFolderInTransaction(
  transaction: ChatWebFileTransaction,
  fileSystem: FileSystemPort,
  from: string,
  to: string,
  destination?: { transaction: ChatWebFileTransaction; invalidate(): void },
  hooks?: CopyHooks,
): Promise<number> {
  return transaction.enqueue(
    async () => {
      const bytes = await copyChatWebFolder(fileSystem, from, to, hooks);
      destination?.invalidate();
      return bytes;
    },
    "copy",
    destination?.transaction,
  );
}

async function copyFolderEntries(
  fileSystem: FileSystemPort,
  from: string,
  to: string,
  entries: readonly FileSystemEntry[],
  owned: CopiedEntry[],
): Promise<number> {
  let bytes = 0;
  for (const { name, kind } of entries) {
    if (!name || name === "." || name.includes("..") || /[/\\]/u.test(name)) continue;
    if (kind === "folder" && name === ".pending") continue;
    const source = resolveInsideVaultFolder(from, name);
    const target = resolveInsideVaultFolder(to, name);
    if (kind === "folder") {
      const children = await fileSystem.list(source);
      await requireMissing(fileSystem, target);
      await fileSystem.createFolder(target);
      owned.push({ path: target, kind });
      bytes += await copyFolderEntries(fileSystem, source, target, children, owned);
    } else {
      const content = await fileSystem.readBinary(source);
      await requireMissing(fileSystem, target);
      owned.push({ path: target, kind });
      await fileSystem.writeBinary(target, content);
      bytes += content.byteLength;
    }
  }
  return bytes;
}

async function requireMissing(fileSystem: FileSystemPort, path: string): Promise<void> {
  if (await fileSystem.exists(path)) throw new Error("Chat web page destination already exists.");
}

async function removeCopiedEntries(
  fileSystem: FileSystemPort,
  entries: CopiedEntry[],
  onWarning?: (error: unknown) => void,
): Promise<void> {
  for (const { path, kind } of entries.reverse()) {
    try {
      if (!(await fileSystem.exists(path))) continue;
      if (kind === "file") await fileSystem.remove(path);
      else if ((await fileSystem.list(path)).length === 0) await fileSystem.removeFolder(path);
    } catch (error) {
      onWarning?.(error);
    }
  }
}
