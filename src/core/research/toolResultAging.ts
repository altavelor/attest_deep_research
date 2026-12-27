import type { ChatMessage } from "@core/agent/protocol";
import {
  DIRECT_PAGE_READING,
  WEB_FETCH_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
  WEB_SEARCH_TOOL,
  type PageReadingTools,
} from "@core/agent/toolNames";

export interface AgingCall {
  tool: string;
  round: number;
}

export interface AgingOptions {
  currentRound: number;
  keepRounds?: number;
  triggerChars?: number;
  minResultChars?: number;
  reading?: PageReadingTools;
}

export interface AgingReplacement {
  index: number;
  message: ChatMessage;
}

export interface AgingOutcome {
  replacements: AgingReplacement[];
  aged: number;
  savedChars: number;
}

export const DEFAULT_AGING_KEEP_ROUNDS = 3;
export const DEFAULT_AGING_TRIGGER_CHARS = 30_000;
export const DEFAULT_AGING_MIN_RESULT_CHARS = 1_500;

function searchHint({ open, find, read }: PageReadingTools): string {
  const loads = open === WEB_LOAD_TOOL;
  return (
    `Older search result: snippets were dropped. ${loads ? "Load" : "Fetch"} a page with ${open} by resultId; ` +
    `pages already ${loads ? "loaded" : "read"} stay readable with ${find} / ${read}.`
  );
}

function fetchHint({ find, read }: PageReadingTools): string {
  return (
    `Older page read: the text of pages not marked failed stays readable with ${find} / ${read} by resultId; ` +
    "pages marked failed were not read."
  );
}

function loadHint({ find, read }: PageReadingTools): string {
  return (
    `Older page load: pages not marked failed stay readable with ${find}, or with ${read} and a ` +
    "resultId as chunkId; pages marked failed were not loaded."
  );
}

type JsonRecord = Record<string, unknown>;

/**
 * Replaces the bulky payload of search and fetch results older than the keep window with a short
 * stand-in that keeps every handle. Nothing is replaced until the eligible characters reach the
 * trigger, so the history prefix stays stable between passes; the input is never mutated.
 */
export function ageToolResults(
  messages: readonly ChatMessage[],
  calls: ReadonlyMap<string, AgingCall>,
  options: AgingOptions,
): AgingOutcome {
  const keepRounds = options.keepRounds ?? DEFAULT_AGING_KEEP_ROUNDS;
  const triggerChars = options.triggerChars ?? DEFAULT_AGING_TRIGGER_CHARS;
  const minResultChars = options.minResultChars ?? DEFAULT_AGING_MIN_RESULT_CHARS;
  const replacements: AgingReplacement[] = [];
  let eligibleChars = 0;
  let savedChars = 0;
  messages.forEach((message, index) => {
    if (message.role !== "tool" || message.toolCallId === undefined) return;
    if (message.content.length < minResultChars) return;
    const call = calls.get(message.toolCallId);
    if (!call || call.round >= options.currentRound - keepRounds) return;
    const content = agedContent(call.tool, message.content, options.reading ?? DIRECT_PAGE_READING);
    if (content === undefined) return;
    eligibleChars += message.content.length;
    savedChars += message.content.length - content.length;
    replacements.push({ index, message: { ...message, content } });
  });
  if (eligibleChars < triggerChars || savedChars <= 0) {
    return { replacements: [], aged: 0, savedChars: 0 };
  }
  return { replacements, aged: replacements.length, savedChars };
}

function agedContent(tool: string, content: string, reading: PageReadingTools): string | undefined {
  if (
    tool !== WEB_SEARCH_TOOL &&
    tool !== WEB_FETCH_TOOL &&
    tool !== WEB_FETCH_URL_TOOL &&
    tool !== WEB_LOAD_TOOL
  ) {
    return undefined;
  }
  const payload = parseRecord(content);
  if (!payload || payload.ok !== true || payload.aged === true) return undefined;
  if (tool === WEB_SEARCH_TOOL) return agedSearch(payload, searchHint(reading));
  if (tool === WEB_LOAD_TOOL) return agedFetch(payload.pages, loadHint(reading));
  return agedFetch(tool === WEB_FETCH_URL_TOOL ? [payload] : payload.pages, fetchHint(reading));
}

function agedSearch(payload: JsonRecord, hint: string): string | undefined {
  if (!Array.isArray(payload.results) || hasSearchWarning(payload.diagnostics)) return undefined;
  const results: JsonRecord[] = [];
  for (const item of payload.results) {
    if (!isRecord(item) || typeof item.resultId !== "string" || typeof item.url !== "string") {
      return undefined;
    }
    results.push({
      resultId: item.resultId,
      url: item.url,
      title: typeof item.title === "string" ? item.title : "",
    });
  }
  return JSON.stringify({ aged: true, results, hint });
}

function hasSearchWarning(diagnostics: unknown): boolean {
  if (!isRecord(diagnostics)) return false;
  const failedQueries = diagnostics.failedQueryCount;
  return diagnostics.degraded === true || (typeof failedQueries === "number" && failedQueries > 0);
}

function agedFetch(items: unknown, hint: string): string | undefined {
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const pages: JsonRecord[] = [];
  for (const item of items) {
    if (!isRecord(item)) return undefined;
    if (item.ok === false) {
      const code = isRecord(item.error) ? item.error.code : undefined;
      const resultId = typeof item.resultId === "string" ? item.resultId : undefined;
      const url = typeof item.url === "string" ? item.url : undefined;
      if (resultId === undefined && url === undefined) return undefined;
      pages.push({
        ...(resultId !== undefined ? { resultId } : {}),
        ...(url !== undefined ? { url } : {}),
        failed: true,
        ...(typeof code === "string" ? { code } : {}),
      });
      continue;
    }
    if (
      typeof item.resultId !== "string" ||
      typeof item.url !== "string" ||
      Array.isArray(item.extracts)
    ) {
      return undefined;
    }
    pages.push({
      resultId: item.resultId,
      url: item.url,
      chars: pageChars(item),
      ...(typeof item.status === "string" ? { status: item.status } : {}),
      ...(item.truncated === true ? { truncated: true } : {}),
      ...(typeof item.origin === "string" ? { origin: item.origin } : {}),
      ...agedImages(item),
    });
  }
  return JSON.stringify({ aged: true, pages, hint });
}

const AGED_DESCRIPTION_CHARS = 120;

function agedImages(page: JsonRecord): JsonRecord {
  const imageIds = Array.isArray(page.imageIds)
    ? page.imageIds.filter((id): id is string => typeof id === "string")
    : [];
  const images = Array.isArray(page.images)
    ? page.images.flatMap((image) =>
        isRecord(image) && typeof image.imageId === "string"
          ? [
              {
                imageId: image.imageId,
                ...(typeof image.description === "string"
                  ? { description: image.description.slice(0, AGED_DESCRIPTION_CHARS) }
                  : {}),
              },
            ]
          : [],
      )
    : [];
  return {
    ...(imageIds.length > 0 ? { imageIds } : {}),
    ...(images.length > 0 ? { images } : {}),
  };
}

function pageChars(page: JsonRecord): number {
  if (typeof page.totalChars === "number") return page.totalChars;
  return typeof page.content === "string" ? page.content.length : 0;
}

function parseRecord(content: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(content);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
