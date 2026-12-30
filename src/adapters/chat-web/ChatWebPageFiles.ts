import { measureFolderSize } from "@adapters/indexing";
import type { FileSystemPort } from "@application/ports";
import { readPdfInfo, type ChatWebPageRecord } from "@core/chat/chatWebPage";
import { ELIGIBLE_IMAGE_FORMATS, MAX_STORED_PAGE_IMAGES } from "@core/media/imagePolicy";
import { readStoredImage } from "./chatWebPageImages";
import { MCP_CLAIMED_URL_CHARS, MCP_SERVER_ID_CHARS, MCP_STORED_TEXT_CHARS } from "@core/mcp";
import { isRecord, resolveInsideVaultFolder, sha256Hex } from "@shared";
import { CHAT_WEB_MANIFEST_BYTES } from "./chatWebFileLimits";

export type InvalidManifestPolicy = "discard" | "skip" | "reject";

const SCHEMA_VERSION = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });

type PageManifest = {
  pages: Map<string, ChatWebPageRecord>;
  digests: Map<string, string>;
  removed: Set<string>;
};

const emptyManifest = (): PageManifest => ({
  pages: new Map(),
  digests: new Map(),
  removed: new Set(),
});

export class ChatWebPageFiles {
  private readonly manifest: string;
  private readonly textFolder: string;
  private data?: PageManifest;
  private manifestDigest?: string;
  private readonly vectorFolder: string;
  private invalid = false;
  private written = false;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly maxPageChars: number,
    private readonly onWarning: (error: unknown) => void,
    private readonly onExternalChange: () => void,
  ) {
    this.manifest = resolveInsideVaultFolder(folder, "pages.json");
    this.textFolder = resolveInsideVaultFolder(folder, "pages");
    this.vectorFolder = resolveInsideVaultFolder(folder, "vectors");
  }

  async load(refresh = false): Promise<Map<string, ChatWebPageRecord>> {
    try {
      return (await this.loadManifest(refresh)).pages;
    } catch (error) {
      this.onWarning(error);
      return new Map();
    }
  }

  private async loadManifest(refresh = false): Promise<PageManifest> {
    if (this.data && !refresh) return this.data;
    const stat = await this.fileSystem.stat(this.manifest);
    if (!stat) {
      if (
        this.written ||
        this.data?.pages.size ||
        this.data?.removed.size ||
        (await this.hasEntries(this.textFolder)) ||
        (await this.hasEntries(this.vectorFolder))
      ) {
        throw new Error("The chat web pages manifest is temporarily missing.");
      }
      this.manifestDigest = undefined;
      this.invalid = false;
      return (this.data ??= emptyManifest());
    }
    if (stat.kind !== "file" || stat.size > CHAT_WEB_MANIFEST_BYTES) {
      throw new Error("Invalid chat web pages manifest size.");
    }
    const bytes = await this.fileSystem.readBinary(this.manifest);
    if (bytes.byteLength !== stat.size) {
      throw new Error("Chat web pages manifest changed during read.");
    }
    this.written = true;
    const digest = sha256Hex(bytes);
    if (this.data && this.manifestDigest === digest) return this.data;
    if (this.data) this.onExternalChange();
    this.manifestDigest = digest;
    try {
      this.data = parsePages(decoder.decode(bytes), this.maxPageChars);
      this.invalid = false;
    } catch (error) {
      this.onWarning(error);
      this.invalid = true;
      this.data = emptyManifest();
    }
    return this.data;
  }

  /** Refreshes the manifest before the writer applies its policy for invalid records. */
  async prepareWrite(signal: AbortSignal, policy: InvalidManifestPolicy): Promise<boolean> {
    try {
      await this.loadManifest(true);
    } catch (error) {
      this.forget();
      throw error;
    }
    if (this.invalid && policy === "reject") {
      this.forget();
      throw new Error("Invalid chat web pages manifest.");
    }
    if (this.invalid && policy === "skip") return false;
    if (this.invalid && !signal.aborted) await this.clear();
    return true;
  }

  /** Compares the unstaged manifest with the one that selected the prune candidates. */
  pruneGuard(): (fileSystem: FileSystemPort) => Promise<void> {
    const expected = this.manifestDigest;
    return async (fileSystem) => {
      const stat = await fileSystem.stat(this.manifest);
      if (!stat && expected === undefined) return;
      if (stat?.kind === "file" && stat.size <= CHAT_WEB_MANIFEST_BYTES) {
        const bytes = await fileSystem.readBinary(this.manifest);
        if (bytes.byteLength === stat.size && sha256Hex(bytes) === expected) return;
      }
      throw new Error("The chat web pages manifest changed before pruning.");
    };
  }

  private async hasEntries(folder: string): Promise<boolean> {
    return (
      (await this.fileSystem.exists(folder)) && (await this.fileSystem.list(folder)).length > 0
    );
  }

  async clear(): Promise<void> {
    if (await this.fileSystem.exists(this.folder)) {
      await this.fileSystem.removeFolder(this.folder, { recursive: true });
    }
    this.data = emptyManifest();
    this.manifestDigest = undefined;
    this.invalid = false;
    this.written = false;
  }

  isRemoved(evidenceId: string): boolean {
    return this.data?.removed.has(evidenceId) ?? false;
  }

  digestOf(evidenceId: string): string | undefined {
    return this.data?.digests.get(evidenceId);
  }

  async text(evidenceId: string): Promise<string | undefined> {
    const page = (await this.load()).get(evidenceId);
    if (!page || page.state === "failed") return undefined;
    try {
      const digest = this.data?.digests.get(evidenceId);
      if (!digest) throw new Error("The stored web page must be fetched again to verify its text.");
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
      if (sha256Hex(bytes) !== digest)
        throw new Error("Chat web page text disagrees with its manifest.");
      const text = decoder.decode(bytes);
      if (text.length !== page.chars) throw new Error("Invalid chat web page character count.");
      return text;
    } catch (error) {
      this.onWarning(error);
      return undefined;
    }
  }

  async save(
    page: ChatWebPageRecord,
    bytes: Uint8Array,
    digest: string,
    restores: boolean,
  ): Promise<void> {
    await this.fileSystem.writeBinary(this.pagePath(page.evidenceId), bytes);
    const current = await this.loadManifest();
    const digests = new Map(current.digests).set(page.evidenceId, digest);
    const removed = new Set(current.removed);
    if (restores) removed.delete(page.evidenceId);
    await this.writeManifest({
      pages: new Map(current.pages).set(page.evidenceId, page),
      digests,
      removed,
    });
  }

  async update(records: readonly ChatWebPageRecord[]): Promise<void> {
    const current = await this.loadManifest();
    const pages = new Map(current.pages);
    for (const record of records) pages.set(record.evidenceId, record);
    await this.writeManifest({ ...current, pages });
  }

  async remove(evidenceId: string, deliberate = false): Promise<void> {
    const current = await this.loadManifest();
    const pages = new Map(current.pages);
    const digests = new Map(current.digests);
    const removed = new Set(current.removed);
    const present = pages.delete(evidenceId);
    digests.delete(evidenceId);
    if (deliberate) removed.add(evidenceId);
    if (present || deliberate) await this.writeManifest({ pages, digests, removed });
    await this.fileSystem.removeReplaceable(this.pagePath(evidenceId));
  }

  /** Deletes every stored file without trusting the index state, keeping only removal marks. */
  async wipe(citedIds: Iterable<string>): Promise<void> {
    await this.loadManifest(true).catch(this.onWarning);
    const removed = new Set(
      [...citedIds, ...(this.data?.removed ?? []), ...(this.data?.pages.keys() ?? [])].filter(
        encodeEvidenceId,
      ),
    );
    await this.removeFolderIfPresent(resolveInsideVaultFolder(this.folder, ".pending"));
    if (removed.size) await this.writeManifest({ ...emptyManifest(), removed });
    else await this.clear();
    await this.removeFolderIfPresent(this.textFolder);
    await this.removeFolderIfPresent(this.vectorFolder);
  }

  private async removeFolderIfPresent(folder: string): Promise<void> {
    if (await this.fileSystem.exists(folder)) {
      await this.fileSystem.removeFolder(folder, { recursive: true });
    }
  }

  private async writeManifest(data: PageManifest): Promise<void> {
    const { pages, digests, removed } = data;
    for (const id of pages.keys()) if (!encodeEvidenceId(id)) throw invalidEvidenceId();
    for (const id of removed) if (!encodeEvidenceId(id)) throw invalidEvidenceId();
    const manifest = encoder.encode(
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        pages: [...pages.values()].map((page) => {
          const contentDigest = digests.get(page.evidenceId);
          return contentDigest ? { ...page, contentDigest } : page;
        }),
        ...(removed.size ? { removed: [...removed] } : {}),
      }),
    );
    if (manifest.byteLength > CHAT_WEB_MANIFEST_BYTES)
      throw new Error("Chat web pages manifest too large.");
    await this.fileSystem.writeBinary(this.manifest, manifest);
    this.written = true;
    this.data = data;
    this.manifestDigest = sha256Hex(manifest);
  }

  async size(): Promise<number> {
    const manifest = (await this.fileSystem.stat(this.manifest))?.size ?? 0;
    return manifest + (await chatFolderSize(this.fileSystem, this.textFolder));
  }

  forget(): void {
    this.data = undefined;
    this.manifestDigest = undefined;
    this.invalid = false;
  }

  forgetManifestPresence(): void {
    this.written = false;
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

function parsePages(text: string, maxPageChars: number): PageManifest {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.pages)) {
    throw new Error("Invalid chat web pages manifest.");
  }
  const { pages, digests, removed } = emptyManifest();
  if (value.removed !== undefined) {
    if (!Array.isArray(value.removed)) throw invalidEvidenceId();
    for (const id of value.removed) {
      if (typeof id !== "string" || !encodeEvidenceId(id) || removed.has(id))
        throw invalidEvidenceId();
      removed.add(id);
    }
  }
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
    const { contentDigest, pdf: storedPdf, ...fields } = page;
    const pdf = readPdfInfo(storedPdf);
    const record = pdf ? { ...fields, pdf } : fields;
    if (contentDigest !== undefined) {
      if (!/^[0-9a-f]{64}$/u.test(contentDigest) || page.state === "failed") {
        throw new Error("Invalid chat web page digest.");
      }
      digests.set(page.evidenceId, contentDigest);
    }
    if (removed.has(page.evidenceId)) throw new Error("Invalid chat web page record.");
    pages.set(
      page.evidenceId,
      record.images
        ? { ...record, images: record.images.slice(0, MAX_STORED_PAGE_IMAGES).map(readStoredImage) }
        : record,
    );
  }
  return { pages, digests, removed };
}

function isPage(page: unknown): page is ChatWebPageRecord & { contentDigest?: string } {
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
    (page.mcp === undefined || isStoredMcpOrigin(page.mcp)) &&
    (page.error === undefined || typeof page.error === "string") &&
    (page.contentDigest === undefined || typeof page.contentDigest === "string") &&
    (page.images === undefined || (Array.isArray(page.images) && page.images.every(isImage))) &&
    (page.links === undefined || (Array.isArray(page.links) && page.links.every(isLink))) &&
    [page.chars, page.chunks, page.bytes].every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    ) &&
    typeof page.truncated === "boolean" &&
    typeof page.cited === "boolean"
  );
}

function isStoredMcpOrigin(origin: unknown): boolean {
  return (
    isRecord(origin) &&
    hasStrings(origin, ["serverId", "serverName", "tool"]) &&
    hasStrings(origin, ["claimedUrl"], true) &&
    (origin.serverId as string).length <= MCP_SERVER_ID_CHARS &&
    (origin.serverName as string).length <= MCP_STORED_TEXT_CHARS &&
    (origin.tool as string).length <= MCP_STORED_TEXT_CHARS &&
    ((origin.claimedUrl as string | undefined)?.length ?? 0) <= MCP_CLAIMED_URL_CHARS &&
    typeof origin.embed === "boolean"
  );
}

function isLink(link: unknown): boolean {
  return isRecord(link) && hasStrings(link, ["text", "url"]);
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
