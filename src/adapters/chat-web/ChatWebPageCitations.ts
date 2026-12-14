import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ChatWebPageFiles } from "./ChatWebPageFiles";

export class ChatWebPageCitations {
  private durable?: ReadonlySet<string>;
  private readonly pending = new Set<string>();

  constructor(
    private readonly files: ChatWebPageFiles,
    private readonly load?: () => Promise<readonly string[]>,
  ) {}

  async reconcile(refresh = false): Promise<void> {
    if (this.load && (refresh || !this.durable)) this.durable = new Set(await this.load());
  }

  add(ids: readonly string[]): void {
    for (const id of ids) this.pending.add(id);
  }

  delete(id: string): void {
    this.pending.delete(id);
  }

  has(id: string, deliberateRead = false): boolean {
    return (
      (deliberateRead || !this.files.isRemoved(id)) &&
      (this.pending.has(id) || this.durable?.has(id) === true)
    );
  }

  record(page: ChatWebPageRecord): ChatWebPageRecord {
    return !page.cited && this.has(page.evidenceId) ? { ...page, cited: true } : page;
  }

  ids(): Set<string> {
    return new Set([...(this.durable ?? []), ...this.pending]);
  }

  forgetDurable(): void {
    this.durable = undefined;
  }

  clear(): void {
    this.pending.clear();
  }
}
