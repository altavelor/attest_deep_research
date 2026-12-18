import type { ImageCandidate } from "@core/media/imageCandidate";
import type { McpSourceOrigin } from "@core/model/source";
import type { PageLink } from "@core/web/pageLink";

/** Which MCP server and tool supplied the text of a stored page, and whether that text may go to the embedding model. */
export type McpStoredOrigin = McpSourceOrigin & { embed: boolean };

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
  mcp?: McpStoredOrigin;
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
  | "mcp"
  | "images"
  | "links"
  | "status"
> & { text: string };

/** Returns the origin of a stored page's text as a source carries it, without the consent to embed. */
export function storedMcpOrigin(stored: McpStoredOrigin): McpSourceOrigin {
  const { serverId, serverName, tool, claimedUrl } = stored;
  return { serverId, serverName, tool, ...(claimedUrl === undefined ? {} : { claimedUrl }) };
}
