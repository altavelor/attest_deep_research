import type { WebPageFetchResult } from "@application/ports";
import { extractReadablePage } from "./DuckDuckGoParser";
import { extractPageImages } from "./images/pageImages";
import { extractPageLinks } from "./pageLinks";
import { SCRIPT_DATA_HEADING } from "./scriptData";
import type { RawPageResult } from "./WebPageFetcher";

const MAX_SHELL_TEXT_CHARS = 200;
const MIN_SHELL_HTML_CHARS = 10_000;

/** Tells a page that ships markup and scripts but leaves its text to be rendered on the client. */
function isClientRenderedShell(html: string, text: string): boolean {
  return (
    text.length < MAX_SHELL_TEXT_CHARS &&
    html.length >= MIN_SHELL_HTML_CHARS &&
    !text.includes(SCRIPT_DATA_HEADING) &&
    /<script/i.test(html)
  );
}

export function readTextPage(
  raw: Extract<RawPageResult, { ok: true }>,
  maxContentChars: number,
): WebPageFetchResult {
  const page =
    raw.contentType === "text/plain"
      ? undefined
      : extractReadablePage(raw.rawText, maxContentChars + 1);
  const extracted =
    page === undefined
      ? raw.rawText
          .replace(/\r\n?/g, "\n")
          .replace(/[ \t]+/g, " ")
          .replace(/^ | $/gm, "")
          .replace(/\n{3,}/g, "\n\n")
          .replace(/^\n+|\n+$/g, "")
      : page.text;
  const shell = raw.contentType !== "text/plain" && isClientRenderedShell(raw.rawText, extracted);
  if (!extracted || shell) {
    return {
      ok: false,
      error: {
        code: "web-fetch-empty-content",
        message: shell
          ? "Page text is rendered by scripts and could not be read."
          : "Page contained no readable text.",
        retryable: false,
      },
    };
  }

  const content = extracted.slice(0, maxContentChars);
  return {
    ok: true,
    url: raw.url,
    finalUrl: raw.finalUrl,
    content,
    contentType: raw.contentType,
    bytes: raw.byteLength,
    truncated: raw.truncated || extracted.length > maxContentChars,
    redirects: raw.redirects,
    ...(raw.contentType === "text/plain"
      ? {}
      : {
          pageImages: extractPageImages({
            html: raw.rawText,
            baseUrl: raw.finalUrl,
            positioned: page?.images,
            text: content,
          }),
          pageLinks: extractPageLinks(raw.rawText, raw.finalUrl),
        }),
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
