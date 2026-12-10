export interface PageExtractRequest {
  task: string;
  text: string;
  signal?: AbortSignal;
}

/** Proposes quotes of a page that help with a task; the quotes are untrusted until checked against the page text. */
export interface PageExtractor {
  extract(request: PageExtractRequest): Promise<{ passages: string[] }>;
}
