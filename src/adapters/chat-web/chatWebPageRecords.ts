import type { ChatWebPages } from "@application/ports";
import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { MAX_STORED_PAGE_IMAGES } from "@core/media";
import { sha256Hex } from "@shared";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });

/** Builds the record and the stored bytes of a page about to be saved over what the chat holds. */
export function prepareChatWebPage(
  input: ChatWebPageInput,
  existing: ChatWebPageRecord | undefined,
  options: {
    maxChars: number;
    now: Date;
    previousDigest?: string;
    cited: boolean;
  },
): { page: ChatWebPageRecord; bytes: Uint8Array; digest: string; sameVersion: boolean } {
  const { text: fullText, ...fields } = input;
  const bytes = encoder.encode(fullText.slice(0, options.maxChars));
  const text = decoder.decode(bytes);
  const digest = sha256Hex(bytes);
  const sameVersion =
    existing?.version === input.version &&
    existing.url === input.url &&
    options.previousDigest === digest;
  const time = options.now.getTime();
  const previous = existing && Date.parse(existing.fetchedAt);
  const now = new Date(
    previous !== undefined && previous >= time ? previous + 1 : time,
  ).toISOString();
  const page: ChatWebPageRecord = {
    ...structuredClone(
      fields.images
        ? { ...fields, images: fields.images.slice(0, MAX_STORED_PAGE_IMAGES) }
        : fields,
    ),
    status: existing?.status === "read" ? "read" : input.status,
    truncated: input.truncated || text.length < fullText.length,
    state: sameVersion && existing.state === "indexed" ? "indexed" : "words-only",
    chunks: sameVersion ? existing.chunks : 0,
    chars: text.length,
    bytes: bytes.byteLength,
    fetchedAt: now,
    usedAt: now,
    cited: options.cited,
  };
  return { page, bytes, digest, sameVersion };
}

/** Builds the record of a page that could not be loaded; it holds no text. */
export function failedChatWebPage(
  input: Parameters<ChatWebPages["recordFailure"]>[0],
  existing: ChatWebPageRecord | undefined,
  options: { now: Date; cited: boolean },
): ChatWebPageRecord {
  const now = options.now.toISOString();
  const { evidenceId, url, title, snippet, error } = input;
  return {
    evidenceId,
    url,
    title,
    snippet,
    error,
    finalUrl: url,
    contentType: "",
    version: "",
    truncated: false,
    status: existing?.status ?? "found",
    state: "failed",
    chars: 0,
    chunks: 0,
    bytes: 0,
    fetchedAt: now,
    usedAt: now,
    cited: options.cited,
  };
}
