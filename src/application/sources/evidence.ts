import { Citation } from "@core/model";
import { RetrievedChunk, SourceReference, WebSourceReference } from "@core/model";
import type { CachedPage, ScriptJsonValue } from "@application/ports";

export interface EvidenceCallProvenance {
  callId: string;
  query?: string;
  tool: "search_index" | "search_web" | "fetch_web_page" | "read_note" | "get_active_note";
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

/** Raised when a run has already registered as many web sources as its budget allows. */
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
  registerWebResult(
    result: { url: string; title: string; snippet: string; rank: number; providerText?: string },
    provenance: { callId: string; query: string; fetch?: boolean },
  ): RegisteredWebResult;
  resolveWebResult(resultId: string): Readonly<WebHandleEntry> | undefined;
  canReadCachedPage(page: Pick<CachedPage, "evidenceId" | "origin" | "version">): boolean;
  reserveWebPage?(resultId: string): (() => void) | null;
  upgradeWebPage(
    resultId: string,
    page: {
      content: string;
      finalUrl: string;
      truncated: boolean;
      callId: string;
      version?: string;
      origin?: "search-provider";
    },
  ): void;
  addWebPassages(
    resultId: string,
    passages: readonly { offset: number; text: string }[],
    callId: string,
  ): readonly { offset: number; text: string }[];
  snapshot(): ResearchEvidenceSnapshot;
  importRegisteredSnapshot(snapshot: ResearchEvidenceSnapshot): void;
  remainingWebCapacity?(): number;
}
