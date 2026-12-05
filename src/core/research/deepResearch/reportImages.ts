import { ARTIFACT_LIMITS, MAX_IMAGE_QUERY_CHARS } from "@core/media";
import { stripReportFences } from "./reportFences";

export const REPORT_IMAGE_FENCE = "attest-images";
export const MAX_REPORT_IMAGE_QUERIES = 3;
export const MAX_REPORT_IMAGES = 4;
const MAX_REPORT_IMAGE_QUERY_WORDS = 6;

export interface ReportImageRequest {
  query: string;
  title?: string;
}

/** Removes image requests from the report and returns only the first three valid ones. */
export function extractReportImageRequests(markdown: string): {
  markdown: string;
  requests: ReportImageRequest[];
} {
  const requests: ReportImageRequest[] = [];
  const stripped = stripReportFences(
    markdown,
    new Map([
      [
        REPORT_IMAGE_FENCE,
        {
          read(body) {
            if (body === undefined || requests.length >= MAX_REPORT_IMAGE_QUERIES) return;
            const request = readImageRequest(body);
            if (request) requests.push(request);
          },
        },
      ],
    ]),
  );
  return { markdown: stripped, requests };
}

function readImageRequest(body: string): ReportImageRequest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

  const { query, title } = value as Record<string, unknown>;
  if (typeof query !== "string" || query.length > MAX_IMAGE_QUERY_CHARS || !query.trim()) {
    return undefined;
  }
  if (query.trim().split(/\s+/u).length > MAX_REPORT_IMAGE_QUERY_WORDS) return undefined;
  const boundedTitle =
    typeof title === "string" ? title.trim().slice(0, ARTIFACT_LIMITS.titleLength) : "";
  return { query: query.trim(), ...(boundedTitle ? { title: boundedTitle } : {}) };
}
