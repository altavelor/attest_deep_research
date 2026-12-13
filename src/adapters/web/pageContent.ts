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
      ? raw.rawText
          .replace(/\r\n?/g, "\n")
          .replace(/[ \t]+/g, " ")
          .replace(/^ | $/gm, "")
          .replace(/\n{3,}/g, "\n\n")
          .replace(/^\n+|\n+$/g, "")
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

/** Reads a JSON or CSV response as bounded text, keeping its line breaks and doing no HTML extraction. */
export function readDataPage(
  raw: Extract<RawPageResult, { ok: true }>,
  maxContentChars: number,
): WebPageFetchResult {
  const text = raw.rawText.trim();
  if (!text) {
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
    content: text.slice(0, maxContentChars),
    contentType: raw.contentType,
    bytes: raw.byteLength,
    truncated: raw.truncated || text.length > maxContentChars,
    redirects: raw.redirects,
  };
}
