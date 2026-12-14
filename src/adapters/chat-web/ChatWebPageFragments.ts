import type { ChatWebPageFragment, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { pagePositions } from "@core/web";
import { MAX_CACHED_CHARS } from "./ChatWebPageSearch";
import { chatWebChunking, chatWebTextChunks, type ChatWebChunking } from "./ChatWebPageVectors";

/** Derives the ordered fragments of a whole stored page, with where each one starts. */
export function chatWebPageFragments(
  page: ChatWebPageRecord,
  text: string,
  config: ChatWebChunking | null,
): ChatWebPageFragment[] {
  const chunks = chatWebTextChunks(page, text, config);
  const positions = pagePositions(
    text,
    chunks.map((chunk) => chunk.offset),
    { pdfPages: page.contentType === "application/pdf" },
  );
  return chunks.map((chunk, ordinal) => ({
    id: chunk.id,
    ordinal,
    count: chunks.length,
    start: chunk.offset,
    end: chunk.offset + chunk.text.length,
    ...positions[ordinal]!,
    text: chunk.text,
  }));
}

/**
 * Reads consecutive fragments, given in ordinal order, as one slice of the stored text without their
 * overlaps. The slice reaches the farthest end among them, as a fragment may lie inside another.
 */
export function chatWebFragmentRangeText(
  text: string,
  range: readonly ChatWebPageFragment[],
): string {
  const end = range.reduce((farthest, fragment) => Math.max(farthest, fragment.end), 0);
  return text.slice(range[0]?.start ?? 0, end);
}

interface CachedFragments extends ChatWebChunking {
  text: string;
  contentType: string;
  fragments: readonly ChatWebPageFragment[];
}

/** Keeps the fragments of recently read pages, bounded by the total length of their texts. */
export class ChatWebPageFragmentCache {
  private readonly pages = new Map<string, CachedFragments>();
  private chars = 0;

  constructor(private readonly maxChars = MAX_CACHED_CHARS) {}

  read(
    page: ChatWebPageRecord,
    text: string,
    config: ChatWebChunking | null,
  ): readonly ChatWebPageFragment[] {
    const { evidenceId, contentType } = page;
    const { chunkSize, chunkOverlap } = chatWebChunking(config);
    const cached = this.pages.get(evidenceId);
    const current =
      cached?.text === text &&
      cached.contentType === contentType &&
      cached.chunkSize === chunkSize &&
      cached.chunkOverlap === chunkOverlap;
    const fragments = current ? cached.fragments : chatWebPageFragments(page, text, config);
    if (cached) this.drop(evidenceId, cached);
    this.pages.set(evidenceId, { text, contentType, chunkSize, chunkOverlap, fragments });
    this.chars += text.length;
    for (const [id, entry] of this.pages) {
      if (this.chars <= this.maxChars) break;
      this.drop(id, entry);
    }
    return fragments;
  }

  private drop(evidenceId: string, entry: CachedFragments): void {
    this.pages.delete(evidenceId);
    this.chars -= entry.text.length;
  }
}
