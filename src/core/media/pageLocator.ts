const RENDER_LOCATOR = /^render:([1-9][0-9]{0,4})$/;

/** The locator of a rendered page of a PDF, which the page renderer resolves instead of an image scan. */
export function pageRenderLocator(page: number): string {
  return `render:${page}`;
}

/** Returns the page a render locator names, or undefined for any other locator. */
export function parsePageRenderLocator(locator: string): number | undefined {
  const match = RENDER_LOCATOR.exec(locator);
  return match ? Number.parseInt(match[1], 10) : undefined;
}

/** The candidate id of a rendered page of a vault document, as the registry keys it. */
export function pageCandidateId(documentPath: string, page: number): string {
  return `vault:${documentPath}#${pageRenderLocator(page)}`;
}

/** The candidate id of a rendered page of a web PDF, as the registry keys it. */
export function webPageCandidateId(url: string, page: number): string {
  return `web:${url}#${pageRenderLocator(page)}`;
}

export interface PageRenderSource {
  url: string;
  fileBytes: number;
  page: number;
}

const MAX_RENDER_PAGE = 100_000;
const MAX_RENDER_URL_CHARS = 2_048;

/** Tells whether a value names a page of a web PDF: a bounded http(s) address, a size and a page. */
export function isPageRenderSource(value: unknown): value is PageRenderSource {
  if (typeof value !== "object" || value === null) return false;
  const { url, fileBytes, page } = value as Record<string, unknown>;
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_RENDER_URL_CHARS) {
    return false;
  }
  if (!Number.isSafeInteger(fileBytes) || (fileBytes as number) < 0) return false;
  if (!Number.isInteger(page) || (page as number) < 1 || (page as number) > MAX_RENDER_PAGE) {
    return false;
  }
  try {
    const { protocol, username, password } = new URL(url);
    return (protocol === "https:" || protocol === "http:") && !username && !password;
  } catch {
    return false;
  }
}
