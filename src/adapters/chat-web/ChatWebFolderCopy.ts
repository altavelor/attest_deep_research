import type { FileSystemPort } from "@application/ports";
import { resolveInsideVaultFolder } from "@shared";
import type { ChatWebFileTransaction } from "./ChatWebFileTransaction";

export async function copyChatWebFolder(
  fileSystem: FileSystemPort,
  from: string,
  to: string,
): Promise<number> {
  if (!(await fileSystem.exists(from))) return 0;
  return copyFolderEntries(fileSystem, from, to);
}

export function copyChatWebFolderInTransaction(
  transaction: ChatWebFileTransaction,
  fileSystem: FileSystemPort,
  from: string,
  to: string,
): Promise<number> {
  return transaction.enqueue(() => copyChatWebFolder(fileSystem, from, to), "copy");
}

async function copyFolderEntries(
  fileSystem: FileSystemPort,
  from: string,
  to: string,
): Promise<number> {
  const entries = await fileSystem.list(from);
  await fileSystem.createFolder(to);
  let bytes = 0;
  for (const { name, kind } of entries) {
    if (!name || name === "." || name.includes("..") || /[/\\]/u.test(name)) continue;
    if (kind === "folder" && name === ".pending") continue;
    const source = resolveInsideVaultFolder(from, name);
    const target = resolveInsideVaultFolder(to, name);
    if (kind === "folder") {
      bytes += await copyFolderEntries(fileSystem, source, target);
    } else {
      const content = await fileSystem.readBinary(source);
      await fileSystem.writeBinary(target, content);
      bytes += content.byteLength;
    }
  }
  return bytes;
}
