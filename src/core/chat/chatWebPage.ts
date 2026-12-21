import type { ImageCandidate } from "@core/media/imageCandidate";
import type { PageLink } from "@core/web/pageLink";

export type ChatWebPageStatus = "found" | "read";
export type ChatWebPageState = "indexed" | "words-only" | "failed";

export interface ChatWebPageRecord {
  evidenceId: string;
  url: string;
  finalUrl: string;
  title: string;
  snippet: string;
  contentType: string;
  version: string;
  truncated: boolean;
  origin?: "search-provider";
  images?: ImageCandidate[];
  links?: PageLink[];
  status: ChatWebPageStatus;
  state: ChatWebPageState;
  error?: string;
  chars: number;
  chunks: number;
  bytes: number;
  fetchedAt: string;
  usedAt: string;
  cited: boolean;
}

export interface ChatWebPageFragment {
  id: string;
  ordinal: number;
  count: number;
  start: number;
  end: number;
  headingPath: string[];
  pdfPage?: number;
  text: string;
}

export type ChatWebPageInput = Pick<
  ChatWebPageRecord,
  | "evidenceId"
  | "url"
  | "finalUrl"
  | "title"
  | "snippet"
  | "contentType"
  | "version"
  | "truncated"
  | "origin"
  | "images"
  | "links"
  | "status"
> & { text: string };

export function matchesPruneCandidate(
  page: ChatWebPageRecord,
  candidate: ChatWebPageRecord,
): boolean {
  return (
    page.fetchedAt === candidate.fetchedAt &&
    page.version === candidate.version &&
    (!page.cited || candidate.cited)
  );
}
