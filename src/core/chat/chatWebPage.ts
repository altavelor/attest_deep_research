import type { ImageCandidate } from "@core/media/imageCandidate";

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
  | "status"
> & { text: string };
