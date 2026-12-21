import type { FileSystemEntry, FileSystemPort } from "@application/ports";
import { MAX_STORED_PAGE_CHARS } from "@core/web";
import { resolveInsideVaultFolder } from "@shared";
import { CHAT_WEB_MANIFEST_BYTES, chatWebVectorFileLimit } from "./chatWebFileLimits";
import type { ChatWebFileTransaction } from "./ChatWebFileTransaction";

interface CopyHooks {
  creating?: () => void;
  onWarning?: (error: unknown) => void;
}

type CopiedEntry = Pick<FileSystemEntry, "path" | "kind">;

interface FolderCopy {
  fileSystem: FileSystemPort;
  sourceRoot: string;
  owned: CopiedEntry[];
}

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
  hooks?.creating?.();
  const copy: FolderCopy = { fileSystem, sourceRoot: from, owned: [] };
  try {
    await createCopyFolder(copy, to);
    return await copyFolderEntries(copy, from, to, entries);
  } catch (error) {
    await removeCopiedEntries(fileSystem, copy.owned, hooks?.onWarning);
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
  copy: FolderCopy,
  from: string,
  to: string,
  entries: readonly FileSystemEntry[],
): Promise<number> {
  const { fileSystem, owned } = copy;
  let bytes = 0;
  for (const { name, kind } of entries) {
    if (!name || name === "." || name.includes("..") || /[/\\]/u.test(name)) continue;
    if (kind === "folder" && name === ".pending") continue;
    const source = resolveInsideVaultFolder(from, name);
    const target = resolveInsideVaultFolder(to, name);
    if (kind === "folder") {
      const children = await fileSystem.list(source);
      await createCopyFolder(copy, target);
      bytes += await copyFolderEntries(copy, source, target, children);
    } else {
      const content = await readCopyFile(copy, source);
      await requireMissing(fileSystem, target);
      owned.push({ path: target, kind });
      await fileSystem.writeBinary(target, content);
      bytes += content.byteLength;
    }
  }
  return bytes;
}

async function createCopyFolder(copy: FolderCopy, path: string): Promise<void> {
  await requireMissing(copy.fileSystem, path);
  copy.owned.push({ path, kind: "folder" });
  await copy.fileSystem.createFolder(path);
}

async function readCopyFile(copy: FolderCopy, path: string): Promise<Uint8Array> {
  const relative = path.slice(copy.sourceRoot.length + 1);
  const limit = copiedFileLimit(relative);
  const stat = await copy.fileSystem.stat(path);
  if (
    stat?.kind !== "file" ||
    !Number.isSafeInteger(stat.size) ||
    stat.size < 0 ||
    stat.size > limit
  ) {
    throw new Error("Invalid chat web file size.");
  }
  const bytes = await copy.fileSystem.readBinary(path);
  if (bytes.byteLength !== stat.size) throw new Error("Chat web file size changed during copy.");
  return bytes;
}

function copiedFileLimit(path: string): number {
  if (path.startsWith("pages/")) return MAX_STORED_PAGE_CHARS * 3;
  if (path.startsWith("vectors/")) return chatWebVectorFileLimit(path.slice("vectors/".length));
  return CHAT_WEB_MANIFEST_BYTES;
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
      if ((await fileSystem.stat(path))?.kind !== kind) continue;
      if (kind === "file") await fileSystem.remove(path);
      else if ((await fileSystem.list(path)).length === 0) await fileSystem.removeFolder(path);
    } catch (error) {
      onWarning?.(error);
    }
  }
}
