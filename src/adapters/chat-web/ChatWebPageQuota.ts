import type { ChatWebPageCitations } from "./ChatWebPageCitations";
import type { ChatWebPageFiles } from "./ChatWebPageFiles";
import type { ChatWebPageVectors } from "./ChatWebPageVectors";

/** Keeps one chat index within its byte quota by evicting the least valuable uncited pages, text an MCP server supplied first. */
export class ChatWebPageQuota {
  private eviction?: { ids: Set<string>; abort: () => void };

  constructor(
    private readonly files: ChatWebPageFiles,
    private readonly vectors: ChatWebPageVectors,
    private readonly citations: ChatWebPageCitations,
    private readonly limits: { readonly maxBytes: number },
  ) {}

  begin(abort: () => void): void {
    this.eviction = { ids: new Set(), abort };
  }

  end(): void {
    this.eviction = undefined;
  }

  interrupt(citedIds: readonly string[]): void {
    if (citedIds.some((id) => this.eviction?.ids.has(id))) this.eviction?.abort();
  }

  guardRemoval(id: string): void {
    this.eviction?.ids.add(id);
  }

  async size(): Promise<number> {
    return (await this.files.size()) + (await this.vectors.size());
  }

  async fits(): Promise<boolean> {
    return (await this.size()) <= this.limits.maxBytes;
  }

  /** Returns the newest use of the index, or nothing when it holds no uncited page. */
  async lastUse(): Promise<string | undefined> {
    const pages = [...(await this.files.load(true)).values()];
    if (pages.every((page) => this.citations.record(page).cited)) return undefined;
    return pages.reduce((newest, { usedAt }) => (usedAt > newest ? usedAt : newest), "");
  }

  async release(bytes: number, removed: Set<string>): Promise<void> {
    await this.evict("", removed, (await this.size()) - bytes);
  }

  async evict(
    keep: string,
    removed: Set<string>,
    maxBytes = this.limits.maxBytes,
  ): Promise<boolean> {
    if ((await this.size()) <= maxBytes) return true;
    await this.citations.reconcile(true);
    const candidates = [...(await this.files.load()).values()]
      .filter((page) => !this.citations.record(page).cited && page.evidenceId !== keep)
      .sort(
        (left, right) =>
          Number(right.mcp !== undefined) - Number(left.mcp !== undefined) ||
          left.status.localeCompare(right.status) ||
          left.usedAt.localeCompare(right.usedAt),
      );
    for (const page of candidates) {
      if (this.citations.record(page).cited) continue;
      this.guardRemoval(page.evidenceId);
      if (page.state === "indexed") await this.vectors.remove(page);
      await this.files.remove(page.evidenceId);
      removed.add(page.evidenceId);
      if ((await this.size()) <= maxBytes) return true;
    }
    return false;
  }
}
