import { measureFolderSize } from "@adapters/indexing";
import type { FileSystemPort } from "@application/ports";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { ELIGIBLE_IMAGE_FORMATS } from "@core/media/imagePolicy";
import { isRecord, resolveInsideVaultFolder } from "@shared";

const SCHEMA_VERSION = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
const MAX_MANIFEST_BYTES = 50_000_000;

export class ChatWebPageFiles {
  private readonly manifest: string;
  private readonly textFolder: string;
  private pages: Map<string, ChatWebPageRecord> | undefined;
  private invalid = false;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly maxPageChars: number,
    private readonly onWarning: (error: unknown) => void,
  ) {
    this.manifest = resolveInsideVaultFolder(folder, "pages.json");
    this.textFolder = resolveInsideVaultFolder(folder, "pages");
  }

  async load(): Promise<Map<string, ChatWebPageRecord>> {
    if (this.pages) return this.pages;
    try {
      const manifest = await this.fileSystem.stat(this.manifest);
      if (manifest && (manifest.kind !== "file" || manifest.size > MAX_MANIFEST_BYTES)) {
        throw new Error("Invalid chat web pages manifest size.");
      }
      this.pages = manifest
        ? parsePages(await this.fileSystem.readText(this.manifest), this.maxPageChars)
        : new Map();
    } catch (error) {
      this.onWarning(error);
      this.invalid = true;
      this.pages = new Map();
    }
    return this.pages;
  }

  async prepareWrite(): Promise<void> {
    await this.load();
    if (this.invalid) await this.clear();
  }

  async clear(): Promise<void> {
    if (await this.fileSystem.exists(this.folder)) {
      await this.fileSystem.removeFolder(this.folder, { recursive: true });
    }
    this.pages = new Map();
    this.invalid = false;
  }

  async text(evidenceId: string): Promise<string | undefined> {
    const page = (await this.load()).get(evidenceId);
    if (!page || page.state === "failed") return undefined;
    try {
      const path = this.pagePath(evidenceId);
      const stat = await this.fileSystem.stat(path);
      if (
        !stat ||
        stat.kind !== "file" ||
        stat.size !== page.bytes ||
        stat.size > this.maxPageChars * 3
      ) {
        throw new Error("Invalid chat web page text size.");
      }
      const bytes = await this.fileSystem.readBinary(path);
      if (bytes.byteLength !== stat.size)
        throw new Error("Chat web page text changed during read.");
      const text = decoder.decode(bytes);
      if (text.length !== page.chars) throw new Error("Invalid chat web page character count.");
      return text;
    } catch (error) {
      this.onWarning(error);
      return undefined;
    }
  }

  async save(page: ChatWebPageRecord, bytes: Uint8Array): Promise<void> {
    await this.fileSystem.writeBinary(this.pagePath(page.evidenceId), bytes);
    await this.update([page]);
  }

  async update(records: readonly ChatWebPageRecord[], removeId?: string): Promise<void> {
    const pages = new Map(await this.load());
    for (const record of records) {
      if (!encodeEvidenceId(record.evidenceId)) throw invalidEvidenceId();
      pages.set(record.evidenceId, record);
    }
    if (removeId !== undefined) pages.delete(removeId);
    const manifest = encoder.encode(
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, pages: [...pages.values()] }),
    );
    if (manifest.byteLength > MAX_MANIFEST_BYTES)
      throw new Error("Chat web pages manifest too large.");
    await this.fileSystem.writeBinary(this.manifest, manifest);
    this.pages = pages;
  }

  async remove(evidenceId: string): Promise<void> {
    if ((await this.load()).has(evidenceId)) await this.update([], evidenceId);
    await this.fileSystem.removeReplaceable(this.pagePath(evidenceId));
  }

  async size(): Promise<number> {
    const manifest = (await this.fileSystem.stat(this.manifest))?.size ?? 0;
    return manifest + (await chatFolderSize(this.fileSystem, this.textFolder));
  }

  forget(): void {
    this.pages = undefined;
    this.invalid = false;
  }

  private pagePath(evidenceId: string): string {
    const bytes = encodeEvidenceId(evidenceId);
    if (!bytes) throw invalidEvidenceId();
    const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${this.textFolder}/${id}.txt`;
  }
}

/** Caps the hexadecimal filename, including its extension, below 255 bytes. */
function encodeEvidenceId(id: string): Uint8Array | undefined {
  if (!id.length || id.length > 125 || /[\uD800-\uDFFF]/u.test(id)) return undefined;
  const bytes = encoder.encode(id);
  return bytes.length <= 125 ? bytes : undefined;
}

function invalidEvidenceId(): Error {
  return new Error("Invalid chat web evidence ID.");
}

function parsePages(text: string, maxPageChars: number): Map<string, ChatWebPageRecord> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.pages)) {
    throw new Error("Invalid chat web pages manifest.");
  }
  const pages = new Map<string, ChatWebPageRecord>();
  for (const page of value.pages) {
    if (
      !isPage(page) ||
      !encodeEvidenceId(page.evidenceId) ||
      pages.has(page.evidenceId) ||
      page.chars > maxPageChars ||
      page.bytes > page.chars * 3 ||
      (page.state === "failed" && page.chars !== 0) ||
      (page.state === "indexed") !== page.chunks > 0
    )
      throw new Error("Invalid chat web page record.");
    pages.set(page.evidenceId, page);
  }
  return pages;
}

function isPage(page: unknown): page is ChatWebPageRecord {
  return (
    isRecord(page) &&
    hasStrings(page, [
      "evidenceId",
      "url",
      "finalUrl",
      "title",
      "snippet",
      "contentType",
      "version",
      "fetchedAt",
      "usedAt",
    ]) &&
    (page.status === "found" || page.status === "read") &&
    (page.state === "indexed" || page.state === "words-only" || page.state === "failed") &&
    (page.origin === undefined || page.origin === "search-provider") &&
    (page.error === undefined || typeof page.error === "string") &&
    (page.images === undefined || (Array.isArray(page.images) && page.images.every(isImage))) &&
    [page.chars, page.chunks, page.bytes].every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    ) &&
    typeof page.truncated === "boolean" &&
    typeof page.cited === "boolean"
  );
}

function isImage(image: unknown): boolean {
  if (!isRecord(image)) return false;
  const vault = image.vaultSource;
  return (
    hasStrings(image, ["id", "alt", "sourceUrl", "sourceLabel"]) &&
    hasStrings(image, ["thumbnailUrl", "fullUrl", "caption", "licenceName", "licenceUrl"], true) &&
    ["width", "height"].every(
      (key) => image[key] === undefined || typeof image[key] === "number",
    ) &&
    (image.licensed === undefined || typeof image.licensed === "boolean") &&
    (image.origin === "provider" || image.origin === "page" || image.origin === "document") &&
    (image.format === undefined ||
      ELIGIBLE_IMAGE_FORMATS.some((format) => image.format === format)) &&
    (vault === undefined ||
      (isRecord(vault) &&
        hasStrings(vault, ["documentPath", "locator"]) &&
        hasStrings(vault, ["contentHash"], true)))
  );
}

function hasStrings(value: Record<string, unknown>, keys: string[], optional = false): boolean {
  return keys.every(
    (key) => typeof value[key] === "string" || (optional && value[key] === undefined),
  );
}

export async function chatFolderSize(fileSystem: FileSystemPort, folder: string): Promise<number> {
  if (!(await fileSystem.exists(folder))) return 0;
  const size = await measureFolderSize(fileSystem, folder);
  if (size === null) throw new Error("The chat web folder could not be measured.");
  return size;
}
