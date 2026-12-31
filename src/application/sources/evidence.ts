import { Citation } from "@core/model";
import type {
  McpSourceOrigin,
  RetrievedChunk,
  SourceReference,
  WebSourceReference,
} from "@core/model";
import { isMcpSource, mcpSourceUrl } from "@core/retrieval";
import type { ScriptJsonValue } from "@application/ports";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { sha256Hex } from "@shared/sha256";
import type { PageExtract, PageExtractCandidate } from "@core/web";
import { validatePublicWebUrl } from "./WebUrlPolicy";

export interface EvidenceCallProvenance {
  callId: string;
  query?: string;
  tool: "search_index" | "search_web" | "fetch_web_page" | "read_note" | "get_active_note" | "mcp";
}

export interface EvidenceProvenance {
  evidenceId: string;
  calls: readonly EvidenceCallProvenance[];
  page?: { finalUrl: string; truncated: boolean };
}

export interface ResearchEvidenceSnapshot {
  evidence: readonly RetrievedChunk[];
  citations: readonly Citation[];
  provenance: readonly EvidenceProvenance[];
}

/** Returns the shared identifier for a validated canonical page URL. */
export function webEvidenceId(canonicalUrl: string): string {
  return `web:${sha256Hex(canonicalUrl)}`;
}

/** Returns the identifier of the stored page a cited web source keeps, or undefined when no public address names one. */
export function citedWebEvidenceId(source: WebSourceReference): string | undefined {
  if (isMcpSource(source)) return webEvidenceId(source.url);
  const url = validatePublicWebUrl(source.url);
  return url.ok ? webEvidenceId(url.url) : undefined;
}

/** Returns the identifier of the source an MCP server's full result text makes. */
export function mcpEvidenceId(serverId: string, fullText: string): string {
  return webEvidenceId(mcpSourceUrl(serverId, sha256Hex(fullText)));
}

export interface RegisteredWebResult {
  resultId: string;
  evidenceId: string;
  canonicalUrl: string;
}

export interface WebHandleEntry extends RegisteredWebResult {
  source: WebSourceReference;
  providerText?: string;
  pageOrigin?: "direct" | "search-provider";
}

export interface ComputationRecord {
  computationId: string;
  callId: string;
  purpose?: string;
  code: string;
  inputs: ScriptJsonValue;
  result: ScriptJsonValue;
  logs: readonly string[];
}

export interface ComputationRecorder {
  registerComputation(computation: Omit<ComputationRecord, "computationId">): string;
}

/** Raised when every opened-page slot of a run is taken. */
export class WebResultCapacityError extends Error {
  constructor(readonly capacity: number) {
    super(`Web result registry capacity exceeded (${capacity}).`);
    this.name = "WebResultCapacityError";
  }
}

export function isWebResultCapacityError(error: unknown): error is WebResultCapacityError {
  return error instanceof WebResultCapacityError;
}

export interface EvidenceRegistry {
  registerIndexChunk(chunk: RetrievedChunk, provenance: { callId: string; query: string }): string;
  registerNoteEvidence(
    input: { evidenceId: string; source: SourceReference; content: string },
    provenance: { callId: string; tool: "read_note" | "get_active_note" },
  ): string;
  registerMcpResult(
    input: { origin: McpSourceOrigin; title: string; text: string; fullText: string },
    provenance: { callId: string },
  ): string;
  registerMcpPage(
    page: { url: string; title: string; snippet: string; origin: McpSourceOrigin },
    provenance: { callId: string },
  ): RegisteredWebResult;
  registerWebResult(
    result: { url: string; title: string; snippet: string; rank: number; providerText?: string },
    provenance: { callId: string; query: string; fetch?: boolean },
  ): RegisteredWebResult;
  resolveWebResult(resultId: string): Readonly<WebHandleEntry> | undefined;
  canReadStoredPage(
    page: Pick<ChatWebPageRecord, "evidenceId" | "origin" | "version"> & {
      fetchedAt?: string;
      text?: string;
    },
    options?: { allowRefresh?: boolean },
  ): boolean;
  reserveWebPage?(resultId: string): (() => void) | null;
  /** Counts a page as opened without recording any of its text as read. */
  commitWebPage?(resultId: string): void;
  upgradeWebPage(
    resultId: string,
    page: {
      content: string;
      finalUrl: string;
      truncated: boolean;
      callId: string;
      version?: string;
      storedAt?: string;
      origin?: "search-provider";
    },
  ): void;
  addWebPassages(
    resultId: string,
    passages: readonly PageExtractCandidate[],
    callId: string,
  ): readonly PageExtract[];
  snapshot(): ResearchEvidenceSnapshot;
  importRegisteredSnapshot(snapshot: ResearchEvidenceSnapshot): void;
}
