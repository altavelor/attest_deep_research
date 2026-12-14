export interface PageExtractRequest {
  task: string;
  kind?: "question";
  text: string;
  maxExtracts?: number;
  signal?: AbortSignal;
}

export interface PageExtractResult {
  passages: string[];
  cut?: true;
}

/** Proposes quotes of a page that help with a task; the quotes are untrusted until checked against the page text. */
export interface PageExtractor {
  extract(request: PageExtractRequest): Promise<PageExtractResult>;
}
