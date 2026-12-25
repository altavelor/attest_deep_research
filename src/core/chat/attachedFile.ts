import type { SourceReference } from "@core/model";

export const ATTACHED_FILE_PREFIX = "attest-file:";
export const MAX_DISK_FILES_PER_REQUEST = 10;
export const MAX_DISK_FILE_BYTES = 32 * 1024 * 1024;
export const MOBILE_MAX_DISK_FILE_BYTES = 16 * 1024 * 1024;

const MAX_NAME_CHARS = 120;
const MAX_EXTENSION_CHARS = 16;
const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PATH_CHARS = ATTACHED_FILE_PREFIX.length + 64 + 1 + MAX_NAME_CHARS;
const UNSAFE_NAME_CHARS = /[\\/\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/** A file from disk kept for a chat: its stored id, sanitized name and size. */
export interface AttachedFileRef {
  id: string;
  name: string;
  bytes: number;
}

export function isAttachedFileId(id: string): boolean {
  return FILE_ID.test(id);
}

/**
 * Makes an untrusted file name safe to show and to carry inside a virtual path: separators,
 * control and direction characters are replaced and the length is bounded. Returns undefined for
 * a name that keeps no stem or whose extension would change.
 */
export function safeAttachedName(name: string): string | undefined {
  const cleaned = name.replace(UNSAFE_NAME_CHARS, "_").trim();
  const dot = cleaned.lastIndexOf(".");
  const extension = dot < 0 ? "" : cleaned.slice(dot);
  const rawDot = name.lastIndexOf(".");
  if (extension !== (rawDot < 0 ? "" : name.slice(rawDot))) return undefined;
  if (extension.length > MAX_EXTENSION_CHARS) return undefined;
  const stem = cleaned
    .slice(0, cleaned.length - extension.length)
    .slice(0, MAX_NAME_CHARS - extension.length)
    .replace(/[\ud800-\udbff]$/, "")
    .trimEnd();
  return /^\.*$/.test(stem) ? undefined : `${stem}${extension}`;
}

/** An untrusted name as it is shown: without unsafe characters and bounded, even if refused. */
export function shownFileName(name: string): string {
  return safeAttachedName(name) ?? name.replace(UNSAFE_NAME_CHARS, "_").slice(0, MAX_NAME_CHARS);
}

/** The virtual path under which a stored file takes part in a request. */
export function attachedFilePath(ref: Pick<AttachedFileRef, "id" | "name">): string {
  return `${ATTACHED_FILE_PREFIX}${ref.id}/${ref.name}`;
}

/** Tells whether a path names a stored file and so must never be opened or linked as a vault path. */
export function isAttachedFilePath(path: string): boolean {
  return path.startsWith(ATTACHED_FILE_PREFIX);
}

export function parseAttachedFilePath(path: string): { id: string; name: string } | undefined {
  if (!isAttachedFilePath(path) || path.length > MAX_PATH_CHARS) return undefined;
  const rest = path.slice(ATTACHED_FILE_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash < 0) return undefined;
  const id = rest.slice(0, slash);
  const name = rest.slice(slash + 1);
  return isAttachedFileId(id) && safeAttachedName(name) === name ? { id, name } : undefined;
}

/** What a user reads for a path: the file name of a stored file, any other path as it is. */
export function attachedDisplayPath(path: string): string {
  return isAttachedFilePath(path) ? path.slice(path.lastIndexOf("/") + 1) : path;
}

/** A source whose stored-file path is replaced by the file name, for labels a user reads. */
export function attachedDisplaySource(source: SourceReference): SourceReference {
  if (source.kind === "web" || !isAttachedFilePath(source.path)) return source;
  return { ...source, path: attachedDisplayPath(source.path) };
}
