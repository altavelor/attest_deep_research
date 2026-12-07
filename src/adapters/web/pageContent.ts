import type { WebPageFetchResult } from "@application/ports";
import { extractReadableText } from "./DuckDuckGoParser";
import { extractPageImages } from "./images/pageImages";
import type { RawPageResult } from "./WebPageFetcher";

export function readTextPage(
  raw: Extract<RawPageResult, { ok: true }>,
  maxContentChars: number,
): WebPageFetchResult {
  const extracted =
    raw.contentType === "text/plain"
      ? raw.rawText.replace(/\s+/g, " ").trim()
      : extractReadableText(raw.rawText, maxContentChars + 1);
  if (!extracted) {
    return {
      ok: false,
      error: {
        code: "web-fetch-empty-content",
        message: "Page contained no readable text.",
        retryable: false,
      },
    };
  }

  return {
    ok: true,
    url: raw.url,
    finalUrl: raw.finalUrl,
    content: extracted.slice(0, maxContentChars),
    contentType: raw.contentType,
    bytes: raw.byteLength,
    truncated: raw.truncated || extracted.length > maxContentChars,
    redirects: raw.redirects,
    ...(raw.contentType === "text/plain"
      ? {}
      : { pageImages: extractPageImages({ html: raw.rawText, baseUrl: raw.finalUrl }) }),
  };
}
