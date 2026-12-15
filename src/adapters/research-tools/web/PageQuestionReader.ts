import type { PageExtractor } from "@application/ports";
import { MAX_PAGE_EXTRACTS, trimToBoundary } from "@core/web";
import { ConcurrencyLimiter } from "@shared";
import {
  askWithinDeadline,
  MAX_EXTRACTION_PAGE_CHARS,
  MAX_PARALLEL_EXTRACTIONS,
} from "./extractForTask";

export const MAX_READING_PARTS = 4;

export type ReadingFailure = "no-reader" | "timeout" | "error" | "cancelled";

export interface QuestionReading {
  candidates: readonly unknown[];
  partsRead: number;
  readChars: number;
  failure?: ReadingFailure;
}

export interface PageVersionText {
  evidenceId: string;
  version: string;
  text: string;
}

/**
 * Asks the extractor of one run for the quotes of loaded pages that bear on the question of the run.
 * A long page is read in consecutive parts until one fails, and each version of a page is read once
 * unless the reading failed before any part was read.
 */
export class PageQuestionReader {
  private readonly readings = new Map<string, Promise<QuestionReading>>();
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_EXTRACTIONS);

  constructor(
    private readonly extractor?: PageExtractor,
    private readonly question?: string,
  ) {}

  read(page: PageVersionText, signal: AbortSignal): Promise<QuestionReading> {
    const key = `${page.evidenceId}\n${page.version}`;
    const cached = this.readings.get(key);
    if (cached) return cached;
    const reading: Promise<QuestionReading> = this.readParts(page.text, signal).then((result) => {
      const unread = result.partsRead === 0 && result.failure !== undefined;
      if ((unread || result.failure === "cancelled") && this.readings.get(key) === reading) {
        this.readings.delete(key);
      }
      return result;
    });
    this.readings.set(key, reading);
    return reading;
  }

  private async readParts(text: string, signal: AbortSignal): Promise<QuestionReading> {
    const { extractor, question } = this;
    if (!extractor || !question) {
      return { candidates: [], partsRead: 0, readChars: 0, failure: "no-reader" };
    }
    const replies: (readonly unknown[])[] = [];
    let readChars = 0;
    let failure: ReadingFailure | undefined;
    for (const part of readingParts(text)) {
      const request = {
        task: question,
        kind: "question" as const,
        text: part,
        maxExtracts: MAX_PAGE_EXTRACTS,
        signal,
      };
      const answer = await this.limiter
        .run(() => askWithinDeadline(extractor, request), signal)
        .catch(() => ({ failure: "error" as const }));
      if (signal.aborted) failure = "cancelled";
      else if ("failure" in answer) failure = answer.failure;
      if (failure || "failure" in answer) break;
      replies.push(answer.passages);
      readChars += part.length;
    }
    return {
      candidates: interleaved(replies),
      partsRead: replies.length,
      readChars,
      ...(failure ? { failure } : {}),
    };
  }
}

function readingParts(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < text.length && parts.length < MAX_READING_PARTS) {
    const length = partLength(text.slice(start), MAX_READING_PARTS - parts.length - 1);
    parts.push(text.slice(start, start + length));
    start += length;
  }
  return parts;
}

/** Cuts at a word boundary, unless that would leave the later parts more than they can hold. */
function partLength(rest: string, laterParts: number): number {
  const boundary = trimToBoundary(rest, MAX_EXTRACTION_PAGE_CHARS);
  const room = laterParts * MAX_EXTRACTION_PAGE_CHARS;
  const hardCutFits = rest.length - MAX_EXTRACTION_PAGE_CHARS <= room;
  return hardCutFits && rest.length - boundary > room ? MAX_EXTRACTION_PAGE_CHARS : boundary;
}

/** Takes one candidate of every part in turn, so that no part crowds the others out. */
function interleaved(replies: readonly (readonly unknown[])[]): unknown[] {
  const longest = Math.max(0, ...replies.map((reply) => reply.length));
  return Array.from({ length: longest }, (_, rank) =>
    replies.flatMap((reply) => (rank < reply.length ? [reply[rank]] : [])),
  ).flat();
}
