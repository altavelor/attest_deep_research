import type { PageExtractor } from "@application/ports";
import { MAX_EXTRACT_CHARS, selectVerbatimPassages, type PageExtract } from "@core/web";
import { scheduleTimeout } from "@shared";

export const TASK_EXTRACTION_TIMEOUT_MS = 30_000;
export const MAX_EXTRACTION_PAGE_CHARS = 60_000;
export const EXTRACTION_UNAVAILABLE_HINT =
  "Task extraction was unavailable, so the page is returned as usual.";
export const EXTRACTION_EMPTY_HINT =
  "Task extraction matched nothing on this page, so the page is returned as usual.";
export const EXTRACTION_CUT_HINT =
  "Task extraction was cut at its output limit, so the page is returned as usual.";
export const EXTRACTION_TOO_LONG_HINT =
  "The page is too long for task extraction, so it is returned as usual.";

export type TaskExtraction =
  | { kind: "extracts"; extracts: PageExtract[] }
  | { kind: "fallback"; hint: string }
  | { kind: "cancelled" };

export interface TaskExtractionRequest {
  extractor: PageExtractor | undefined;
  task: string;
  text: string;
  maxExtracts: number;
  signal?: AbortSignal;
}

/**
 * Asks the extractor for quotes of the page that help with the task and keeps only those that are
 * verbatim in the page text. A missing extractor, an error, the deadline, a page over the input cap
 * or no valid quote ends in a fallback with a hint that says whether the reply was cut, and a stopped run ends as cancelled.
 */
export async function extractForTask(request: TaskExtractionRequest): Promise<TaskExtraction> {
  if (!request.extractor) return { kind: "fallback", hint: EXTRACTION_UNAVAILABLE_HINT };
  if (request.text.length > MAX_EXTRACTION_PAGE_CHARS) {
    return { kind: "fallback", hint: EXTRACTION_TOO_LONG_HINT };
  }
  const outcome = await askWithinDeadline(request.extractor, request);
  if (request.signal?.aborted) return { kind: "cancelled" };
  if (outcome === null) return { kind: "fallback", hint: EXTRACTION_UNAVAILABLE_HINT };
  const extracts = selectVerbatimPassages(request.text, outcome.passages, {
    maxExtracts: request.maxExtracts,
    maxChars: MAX_EXTRACT_CHARS,
  });
  return extracts.length > 0
    ? { kind: "extracts", extracts }
    : { kind: "fallback", hint: outcome.cut ? EXTRACTION_CUT_HINT : EXTRACTION_EMPTY_HINT };
}

async function askWithinDeadline(
  extractor: PageExtractor,
  request: TaskExtractionRequest,
): Promise<{ passages: readonly unknown[]; cut: boolean } | null> {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  let settle: (value: null) => void = () => undefined;
  const stopped = new Promise<null>((resolve) => {
    settle = resolve;
  });
  const timer = scheduleTimeout(() => {
    stop();
    settle(null);
  }, TASK_EXTRACTION_TIMEOUT_MS);
  const onAbort = (): void => {
    stop();
    settle(null);
  };
  if (request.signal?.aborted) onAbort();
  else request.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const answered = extractor
      .extract({
        task: request.task,
        text: request.text,
        maxExtracts: request.maxExtracts,
        signal: controller.signal,
      })
      .then((result) =>
        Array.isArray(result?.passages)
          ? { passages: result.passages, cut: result.cut === true }
          : null,
      )
      .catch(() => null);
    return await Promise.race([answered, stopped]);
  } finally {
    timer.cancel();
    request.signal?.removeEventListener("abort", onAbort);
    stop();
  }
}
