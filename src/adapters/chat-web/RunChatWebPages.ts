import type {
  ChatWebDownload,
  ChatWebJobPage,
  ChatWebPages,
  ChatWebSearchOptions,
  ChatWebSearchResult,
} from "@application/ports";
import {
  matchesPruneCandidate,
  type ChatWebPageInput,
  type ChatWebPageRecord,
} from "@core/chat/chatWebPage";
import { MCP_HANDLE_TEXT_CHARS } from "@core/mcp";
import { findInText, hostAllowed } from "@core/web";
import { ChatWebPageJobs } from "./ChatWebPageJobs";

const HIT_CONTEXT_CHARS = 250;

/**
 * Holds the pages of one run in memory, for reading without an embedding model. The text of MCP
 * results is kept up to `MCP_HANDLE_TEXT_CHARS` characters in all, however many toolsets of the
 * run save it; a save past that is refused.
 */
export class RunChatWebPages implements ChatWebPages {
  readonly direct = true;
  private readonly pages = new Map<string, { record: ChatWebPageRecord; text: string }>();
  private readonly jobs = new ChatWebPageJobs();
  private controller = new AbortController();

  constructor(
    readonly maxPageChars: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get background(): AbortSignal {
    return this.controller.signal;
  }

  async save(
    input: ChatWebPageInput,
    signal?: AbortSignal,
  ): Promise<ChatWebPageRecord | undefined> {
    if (signal?.aborted) return undefined;
    const { text: fullText, ...fields } = input;
    const text = fullText.slice(0, this.maxPageChars);
    if (fields.mcp && this.mcpChars(input.evidenceId) + text.length > MCP_HANDLE_TEXT_CHARS) {
      return undefined;
    }
    const at = this.now().toISOString();
    const record: ChatWebPageRecord = {
      ...fields,
      truncated: input.truncated || text.length < fullText.length,
      state: "words-only",
      chunks: 0,
      chars: text.length,
      bytes: 0,
      fetchedAt: at,
      usedAt: at,
      cited: false,
    };
    this.pages.set(input.evidenceId, { record, text });
    return { ...record };
  }

  private mcpChars(except: string): number {
    let total = 0;
    for (const { record, text } of this.pages.values()) {
      if (record.mcp && record.evidenceId !== except) total += text.length;
    }
    return total;
  }

  async embed(): Promise<void> {}

  expect(job: Promise<void>, page?: ChatWebJobPage): void {
    this.jobs.expect(job, page);
  }

  track(evidenceId: string, download: ChatWebDownload): void {
    if (!this.jobs.downloads.has(evidenceId)) {
      this.jobs.watch(this.jobs.downloads, evidenceId, download, download);
    }
  }

  pending(evidenceId: string): ChatWebDownload | undefined {
    return this.jobs.downloads.get(evidenceId);
  }

  settle(options: Parameters<ChatWebPages["settle"]>[0]): Promise<{ pending: number }> {
    return this.jobs.settle(options);
  }

  async recordFailure(): Promise<void> {}

  async get(evidenceId: string): Promise<ChatWebPageRecord | undefined> {
    const page = this.pages.get(evidenceId);
    return page && { ...page.record };
  }

  async text(evidenceId: string): Promise<string | undefined> {
    return this.pages.get(evidenceId)?.text;
  }

  async list(): Promise<ChatWebPageRecord[]> {
    return Array.from(this.pages.values(), ({ record }) => ({ ...record }));
  }

  async search(query: string, options: ChatWebSearchOptions): Promise<ChatWebSearchResult> {
    const { evidenceIds, hosts = [], limit } = options;
    const hits = Array.from(this.pages.values()).flatMap(({ record, text }) => {
      const visible =
        (!evidenceIds || evidenceIds.includes(record.evidenceId)) &&
        hostAllowed(record.url, hosts) &&
        hostAllowed(record.finalUrl, hosts);
      if (!visible) return [];
      return findInText(text, query, "keywords", HIT_CONTEXT_CHARS).map((match) => ({
        evidenceId: record.evidenceId,
        offset: match.offset,
        text: text.slice(match.offset, match.offset + match.length),
        score: match.score,
      }));
    });
    return {
      hits: hits.sort((left, right) => right.score - left.score).slice(0, limit),
      matches: "words",
    };
  }

  async markRead(): Promise<void> {}

  async markUsed(): Promise<void> {}

  async markCited(): Promise<void> {}

  async remove(evidenceId: string): Promise<void> {
    this.pages.delete(evidenceId);
  }

  async pruneUnchanged(candidates: readonly ChatWebPageRecord[]): Promise<number> {
    let removed = 0;
    for (const candidate of candidates) {
      const page = this.pages.get(candidate.evidenceId)?.record;
      if (page && !this.pending(page.evidenceId) && matchesPruneCandidate(page, candidate)) {
        this.pages.delete(page.evidenceId);
        removed += 1;
      }
    }
    return removed;
  }

  async clear(): Promise<void> {
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    this.pages.clear();
  }

  async size(): Promise<number> {
    return 0;
  }
}
