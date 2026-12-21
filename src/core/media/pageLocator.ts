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
