import type { FileSystemPort } from "@application/ports";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { ELIGIBLE_IMAGE_FORMATS } from "@core/media/imagePolicy";
import { resolveInsideVaultFolder } from "@shared";

const SCHEMA_VERSION = 1;
const encoder = new TextEncoder();

export class ChatWebPageFiles {
  private readonly manifest: string;
  private pages: Map<string, ChatWebPageRecord> | undefined;
  private invalid = false;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly onWarning: (error: unknown) => void,
  ) {
    this.manifest = resolveInsideVaultFolder(folder, "pages.json");
  }

  async load(): Promise<Map<string, ChatWebPageRecord>> {
    if (this.pages) return this.pages;
    try {
      this.pages = (await this.fileSystem.exists(this.manifest))
        ? parsePages(await this.fileSystem.readText(this.manifest))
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
    try {
      return await this.fileSystem.readText(this.pagePath(evidenceId));
    } catch (error) {
      this.onWarning(error);
      return undefined;
    }
  }

  async save(
    page: ChatWebPageRecord,
    text: string,
    existing: ChatWebPageRecord | undefined,
  ): Promise<void> {
    const path = this.pagePath(page.evidenceId);
    const previous =
      existing && existing.state !== "failed" ? await this.text(page.evidenceId) : undefined;
    await this.replace(path, text);
    try {
      await this.update([page]);
    } catch (error) {
      await (
        previous === undefined ? this.fileSystem.remove(path) : this.replace(path, previous)
      ).catch(this.onWarning);
      throw error;
    }
  }

  async update(records: readonly ChatWebPageRecord[], removeId?: string): Promise<void> {
    const pages = new Map(await this.load());
    for (const record of records) pages.set(record.evidenceId, record);
    if (removeId !== undefined) pages.delete(removeId);
    await this.replace(this.manifest, serializePages([...pages.values()]));
    this.pages = pages;
  }

  async remove(page: ChatWebPageRecord): Promise<void> {
    await this.update([], page.evidenceId);
    if (page.state === "failed") return;
    const path = this.pagePath(page.evidenceId);
    await this.fileSystem.removeReplaceable(path);
  }

  async size(): Promise<number> {
    const pages = await this.load();
    const manifestSize = (await this.fileSystem.stat(this.manifest))?.size ?? 0;
    return [...pages.values()].reduce((total, page) => total + page.bytes, manifestSize);
  }

  private pagePath(evidenceId: string): string {
    const id = Array.from(encoder.encode(evidenceId), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return resolveInsideVaultFolder(this.folder, "pages", `${id}.txt`);
  }

  private async replace(path: string, text: string): Promise<void> {
    const temp = `${path}.tmp`;
    try {
      await this.fileSystem.writeText(temp, text);
      await this.fileSystem.rename(temp, path);
    } catch (error) {
      await this.fileSystem.removeReplaceable(temp).catch(this.onWarning);
      throw error;
    }
  }
}

export function pageFileSize(pages: readonly ChatWebPageRecord[]): number {
  return pages.reduce(
    (total, page) => total + page.bytes,
    encoder.encode(serializePages(pages)).byteLength,
  );
}

function serializePages(pages: readonly ChatWebPageRecord[]): string {
  return JSON.stringify({ schemaVersion: SCHEMA_VERSION, pages });
}

function parsePages(text: string): Map<string, ChatWebPageRecord> {
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || value.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.pages)) {
    throw new Error("Invalid chat web pages manifest.");
  }
  const pages = new Map<string, ChatWebPageRecord>();
  for (const page of value.pages) {
    if (!isPage(page) || pages.has(page.evidenceId))
      throw new Error("Invalid chat web page record.");
    pages.set(page.evidenceId, page);
  }
  return pages;
}

function isPage(page: unknown): page is ChatWebPageRecord {
  return (
    isObject(page) &&
    [
      "evidenceId",
      "url",
      "finalUrl",
      "title",
      "snippet",
      "contentType",
      "version",
      "fetchedAt",
      "usedAt",
    ].every((key) => typeof page[key] === "string") &&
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
  if (!isObject(image)) return false;
  const vault = image.vaultSource;
  return (
    ["id", "alt", "sourceUrl", "sourceLabel"].every((key) => typeof image[key] === "string") &&
    ["thumbnailUrl", "fullUrl", "caption", "licenceName", "licenceUrl"].every(
      (key) => image[key] === undefined || typeof image[key] === "string",
    ) &&
    ["width", "height"].every(
      (key) => image[key] === undefined || typeof image[key] === "number",
    ) &&
    (image.licensed === undefined || typeof image.licensed === "boolean") &&
    (image.origin === "provider" || image.origin === "page" || image.origin === "document") &&
    (image.format === undefined ||
      ELIGIBLE_IMAGE_FORMATS.some((format) => image.format === format)) &&
    (vault === undefined ||
      (isObject(vault) &&
        typeof vault.documentPath === "string" &&
        typeof vault.locator === "string" &&
        (vault.contentHash === undefined || typeof vault.contentHash === "string")))
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
