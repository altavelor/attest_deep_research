import type { ImageCandidate } from "@core/media/imageCandidate";
import type { McpSourceOrigin } from "@core/model/source";
import { PAGE_SIGN_REASONS, type PageSignReason } from "@core/media/pageSigns";
import type { PageLink } from "@core/web/pageLink";
import { PDF_RESPONSE_BYTES } from "@core/web/pageLimits";
import { MAX_PDF_PAGES } from "@core/web/pageStructure";

/** Which MCP server and tool supplied the text of a stored page, and whether that text may go to the embedding model. */
export type McpStoredOrigin = McpSourceOrigin & { embed: boolean };

export type ChatWebPageStatus = "found" | "read";
export type ChatWebPageState = "indexed" | "words-only" | "failed";

export interface PdfPageInfo {
  pages: number;
  fileBytes: number;
  flagged: Array<{ page: number; reasons: PageSignReason[] }>;
  noText?: true;
}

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
  mcp?: McpStoredOrigin;
  images?: ImageCandidate[];
  links?: PageLink[];
  pdf?: PdfPageInfo;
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
  | "mcp"
  | "images"
  | "links"
  | "pdf"
  | "status"
> & { text: string };

/** Returns the origin of a stored page's text as a source carries it, without the consent to embed. */
export function storedMcpOrigin(stored: McpStoredOrigin): McpSourceOrigin {
  const { serverId, serverName, tool, claimedUrl } = stored;
  return { serverId, serverName, tool, ...(claimedUrl === undefined ? {} : { claimedUrl }) };
}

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

function isCount(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function readFlaggedPage(
  value: unknown,
  seen: Set<number>,
): { page: number; reasons: PageSignReason[] } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { page, reasons } = value as { page?: unknown; reasons?: unknown };
  if (!isCount(page, 1, MAX_PDF_PAGES) || seen.has(page)) return undefined;
  if (
    !Array.isArray(reasons) ||
    reasons.length === 0 ||
    reasons.length > PAGE_SIGN_REASONS.length
  ) {
    return undefined;
  }
  const known = new Set<PageSignReason>();
  for (const reason of reasons) {
    const match = PAGE_SIGN_REASONS.find((entry) => entry === reason);
    if (!match) return undefined;
    known.add(match);
  }
  seen.add(page);
  return { page, reasons: [...known] };
}

/**
 * Reads the PDF facts of a stored page without throwing: a value that is not a bounded count of
 * pages, a download size and a list of distinct flagged pages is dropped as a whole.
 */
export function readPdfInfo(value: unknown): PdfPageInfo | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { pages, fileBytes, flagged, noText } = value as Record<string, unknown>;
  if (!isCount(pages, 1, MAX_PDF_PAGES) || !isCount(fileBytes, 0, PDF_RESPONSE_BYTES)) {
    return undefined;
  }
  if (!Array.isArray(flagged) || flagged.length > MAX_PDF_PAGES) return undefined;
  if (noText !== undefined && noText !== true) return undefined;
  const seen = new Set<number>();
  const kept: PdfPageInfo["flagged"] = [];
  for (const entry of flagged) {
    const page = readFlaggedPage(entry, seen);
    if (!page) return undefined;
    kept.push(page);
  }
  return { pages, fileBytes, flagged: kept, ...(noText ? { noText: true as const } : {}) };
}
