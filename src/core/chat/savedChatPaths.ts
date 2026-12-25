import type { ChatDisplayMessage } from "@core/conversation";
import { isAttachedFilePath, parseAttachedFilePath } from "./attachedFile";

/** Keeps the vault paths and the well-formed stored-file paths of an untrusted path list. */
export function readContextPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (path): path is string =>
      typeof path === "string" &&
      (!isAttachedFilePath(path) || parseAttachedFilePath(path) !== undefined),
  );
}

/** Drops the invalid context paths of a stored message and keeps the message. */
export function withValidContextPaths(message: ChatDisplayMessage): ChatDisplayMessage {
  const stored: unknown = (message as Partial<ChatDisplayMessage> | null)?.contextPaths;
  if (stored === undefined) return message;
  const { contextPaths: _stored, ...rest } = message;
  const paths = readContextPaths(stored);
  return paths.length > 0 ? { ...rest, contextPaths: paths } : rest;
}
