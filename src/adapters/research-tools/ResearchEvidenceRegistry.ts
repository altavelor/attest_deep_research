import { stableId } from "@adapters/extractors/common";
import { formatCitation, isMcpSourceUrl, mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";
import { Citation } from "@core/model";
import { RetrievedChunk, SourceReference, WebSourceReference } from "@core/model";
import {
  ComputationRecord,
  ComputationRecorder,
  EvidenceCallProvenance,
  EvidenceRegistry,
  RegisteredWebResult,
  ResearchEvidenceSnapshot,
  WebHandleEntry,
  webEvidenceId,
} from "@application/sources";
import { validatePublicWebUrl } from "@application/sources";
import {
  MAX_PAGE_EVIDENCE_CHARS,
  MAX_PROVIDER_PAGE_CHARS,
  MIN_PROVIDER_PAGE_CHARS,
  type PageExtract,
  type PageExtractCandidate,
} from "@core/web";
import {
  composePageEvidence,
  fitPassages,
  holdsImportedText,
  splitPageEvidence,
  type ImportedPage,
  type PageParts,
} from "./pageEvidenceParts";
import { cloneChunk, cloneValue, deepFreeze } from "./evidenceValues";
import { ProviderTextStore } from "./ProviderTextStore";
import { WebPageSlots } from "./WebPageSlots";

interface MutableEvidenceEntry {
  chunk: RetrievedChunk;
  citation: Citation;
  calls: EvidenceCallProvenance[];
  page?: { finalUrl: string; truncated: boolean };
}

export interface ResearchEvidenceRegistryOptions {
  createHandle?: () => string;
  now?: () => Date;
  maxOpenedWebPages?: number;
  directPages?: boolean;
  maxPageEvidenceChars?: number;
}

export const DEFAULT_MAX_OPENED_WEB_PAGES = 25;

/**
 * Registers one answer's evidence under stable IDs and web handles. Listed hits are unbounded; opened
 * pages share a fixed number of slots.
 */
export class ResearchEvidenceRegistry implements EvidenceRegistry, ComputationRecorder {
  private readonly createHandle: () => string;
  private readonly now: () => Date;
  private readonly pageSlots: WebPageSlots;
  private readonly directPages: boolean;
  private readonly maxPageEvidenceChars: number;
  private readonly providerTexts = new ProviderTextStore();
  private readonly imported = new Set<string>();
  private readonly entries = new Map<string, MutableEvidenceEntry>();
  private readonly handles = new Map<string, WebHandleEntry>();
  private readonly handlesByUrl = new Map<string, WebHandleEntry>();
  private readonly pages = new Map<string, PageParts>();
  private readonly computationEntries: ComputationRecord[] = [];
  private version = 0;
  private memo?: { version: number; snapshot: ResearchEvidenceSnapshot };

  constructor(options: ResearchEvidenceRegistryOptions = {}) {
    this.createHandle = options.createHandle ?? (() => `result_${crypto.randomUUID()}`);
    this.now = options.now ?? (() => new Date());
    this.pageSlots = new WebPageSlots(options.maxOpenedWebPages ?? DEFAULT_MAX_OPENED_WEB_PAGES);
    this.directPages = options.directPages === true;
    this.maxPageEvidenceChars = options.maxPageEvidenceChars ?? MAX_PAGE_EVIDENCE_CHARS;
  }

  registerIndexChunk(chunk: RetrievedChunk, provenance: { callId: string; query: string }): string {
    const evidenceId = chunk.id;
    const existing = this.entries.get(evidenceId);
    const call: EvidenceCallProvenance = {
      callId: provenance.callId,
      query: provenance.query,
      tool: "search_index",
    };

    this.version += 1;
    if (existing) {
      appendCall(existing.calls, call);
      existing.chunk.readFromVaultIndex = true;
      const known = existing.chunk.text;
      if (chunk.text.length > known.length && chunk.text.startsWith(known)) {
        existing.chunk = cloneChunk({ ...existing.chunk, text: chunk.text });
      }
      return evidenceId;
    }

    const registeredChunk = cloneChunk({ ...chunk, id: evidenceId, readFromVaultIndex: true });
    this.entries.set(evidenceId, {
      chunk: registeredChunk,
      citation: { ...formatCitation(registeredChunk.source), id: evidenceId },
      calls: [call],
    });
    return evidenceId;
  }

  registerNoteEvidence(
    input: { evidenceId: string; source: SourceReference; content: string },
    provenance: { callId: string; tool: "read_note" | "get_active_note" },
  ): string {
    const existing = this.entries.get(input.evidenceId);
    const call: EvidenceCallProvenance = { callId: provenance.callId, tool: provenance.tool };
    this.version += 1;
    if (existing) {
      appendCall(existing.calls, call);
      existing.chunk.readDirectly = true;
      return input.evidenceId;
    }
    const chunk: RetrievedChunk = {
      id: input.evidenceId,
      source: cloneValue(input.source),
      text: input.content,
      contentHash: stableId(input.content),
      score: 1,
      readDirectly: true,
    };
    this.entries.set(input.evidenceId, {
      chunk,
      citation: { ...formatCitation(chunk.source), id: chunk.id },
      calls: [call],
    });
    return input.evidenceId;
  }

  registerMcpResult(
    input: Parameters<EvidenceRegistry["registerMcpResult"]>[0],
    provenance: { callId: string },
  ): string {
    const version = sha256Hex(input.fullText);
    const url = mcpSourceUrl(input.origin.serverId, version);
    const evidenceId = webEvidenceId(url);
    const call: EvidenceCallProvenance = { callId: provenance.callId, tool: "mcp" };
    const existing = this.entries.get(evidenceId);
    this.version += 1;
    if (existing) {
      appendCall(existing.calls, call);
      return evidenceId;
    }
    const source: WebSourceReference = {
      id: evidenceId,
      kind: "web",
      title: input.title,
      url,
      snippet: "",
      retrievedAt: this.now().toISOString(),
      wasContentFetched: true,
      mcp: cloneValue(input.origin),
    };
    this.entries.set(evidenceId, {
      chunk: {
        id: evidenceId,
        source,
        text: input.text,
        contentHash: stableId(input.text),
        score: 1,
      },
      citation: { ...formatCitation(source), id: evidenceId },
      calls: [call],
    });
    this.pages.set(evidenceId, { head: input.text, passages: [], seq: 0, version });
    return evidenceId;
  }

  registerMcpPage(
    page: Parameters<EvidenceRegistry["registerMcpPage"]>[0],
    provenance: { callId: string },
  ): RegisteredWebResult {
    const call: EvidenceCallProvenance = { callId: provenance.callId, tool: "mcp" };
    const existingHandle = this.handlesByUrl.get(page.url);
    const evidenceId = webEvidenceId(page.url);
    const known = this.entries.get(evidenceId);
    this.version += 1;
    if (known) appendCall(known.calls, call);
    if (existingHandle) return publicWebResult(existingHandle);
    const source: WebSourceReference =
      known?.chunk.source.kind === "web"
        ? known.chunk.source
        : {
            id: evidenceId,
            kind: "web",
            title: page.title,
            url: page.url,
            snippet: page.snippet,
            retrievedAt: this.now().toISOString(),
            wasContentFetched: false,
            mcp: cloneValue(page.origin),
          };
    if (!known) {
      this.entries.set(evidenceId, {
        chunk: {
          id: evidenceId,
          source,
          text: page.snippet,
          contentHash: stableId(page.snippet),
          score: 1,
        },
        citation: { ...formatCitation(source), id: evidenceId },
        calls: [call],
      });
    }
    const handle: WebHandleEntry = {
      resultId: this.uniqueHandle(),
      evidenceId,
      canonicalUrl: page.url,
      source,
    };
    this.handles.set(handle.resultId, handle);
    this.handlesByUrl.set(page.url, handle);
    return publicWebResult(handle);
  }

  registerWebResult(
    result: Parameters<EvidenceRegistry["registerWebResult"]>[0],
    provenance: { callId: string; query: string; fetch?: boolean },
  ): RegisteredWebResult {
    const canonicalUrl = canonicalizeWebUrl(result.url);
    const existingHandle = this.handlesByUrl.get(canonicalUrl);
    const text = result.providerText?.trim() ?? "";
    const providerText =
      text.length >= MIN_PROVIDER_PAGE_CHARS ? text.slice(0, MAX_PROVIDER_PAGE_CHARS) : undefined;
    const call: EvidenceCallProvenance = {
      callId: provenance.callId,
      query: provenance.query,
      tool: "search_web",
    };

    this.version += 1;
    if (existingHandle) {
      if (providerText && this.providerTexts.get(existingHandle.resultId) === undefined) {
        this.providerTexts.put(existingHandle.resultId, providerText);
      }
      const entry = this.entries.get(existingHandle.evidenceId);
      if (entry) {
        appendCall(entry.calls, call);
      }
      return publicWebResult(existingHandle);
    }

    this.assertCanRegisterWebResult(provenance.fetch === true);

    const evidenceId = webEvidenceId(canonicalUrl);
    const resultId = this.uniqueHandle();
    const source: WebSourceReference = {
      id: evidenceId,
      kind: "web",
      title: result.title,
      url: canonicalUrl,
      snippet: result.snippet,
      retrievedAt: this.now().toISOString(),
      wasContentFetched: false,
    };
    const chunk: RetrievedChunk = {
      id: evidenceId,
      source,
      text: result.snippet,
      contentHash: stableId(result.snippet),
      score: 1 / Math.max(1, result.rank),
    };
    const handle: WebHandleEntry = {
      resultId,
      evidenceId,
      canonicalUrl,
      source,
    };

    if (provenance.fetch === true) this.pageSlots.commit(resultId);
    if (providerText) this.providerTexts.put(resultId, providerText);
    const known = this.entries.get(evidenceId);
    if (known) appendCall(known.calls, call);
    else {
      this.entries.set(evidenceId, {
        chunk,
        citation: { ...formatCitation(source), id: evidenceId },
        calls: [call],
      });
    }
    this.handles.set(resultId, handle);
    this.handlesByUrl.set(canonicalUrl, handle);
    return publicWebResult(handle);
  }

  resolveWebResult(resultId: string): Readonly<WebHandleEntry> | undefined {
    const entry = this.handles.get(resultId);
    if (!entry) return undefined;
    const providerText = this.providerTexts.get(resultId);
    return deepFreeze({ ...cloneValue(entry), ...(providerText ? { providerText } : {}) });
  }

  canReadStoredPage(
    page: Parameters<EvidenceRegistry["canReadStoredPage"]>[0],
    { allowRefresh = false } = {},
  ): boolean {
    const current = this.pages.get(page.evidenceId);
    if (!current) {
      if (!allowRefresh) return false;
      const read = this.importedPage(page.evidenceId);
      return !read || page.text === undefined || holdsImportedText(page.text, read);
    }
    return (
      current.origin === page.origin &&
      (current.version === page.version ||
        (allowRefresh &&
          current.origin === undefined &&
          current.storedAt !== undefined &&
          page.fetchedAt !== undefined &&
          Date.parse(page.fetchedAt) > Date.parse(current.storedAt)))
    );
  }

  reserveWebPage(resultId: string): (() => void) | null {
    if (!this.handles.has(resultId)) throw new Error("Unknown web result handle.");
    return this.pageSlots.reserve(resultId);
  }

  commitWebPage(resultId: string): void {
    this.pageSlots.commit(resultId);
  }

  upgradeWebPage(resultId: string, page: Parameters<EvidenceRegistry["upgradeWebPage"]>[1]): void {
    const handle = this.handles.get(resultId);
    if (!handle) {
      throw new Error("Unknown web result handle.");
    }
    const entry = this.entries.get(handle.evidenceId);
    if (!entry || entry.chunk.source.kind !== "web") {
      throw new Error("Registered web evidence is unavailable.");
    }

    const previous =
      this.pages.get(handle.evidenceId) ?? this.restoredParts(handle.evidenceId, page);
    const sameVersion =
      page.version !== undefined &&
      previous?.version === page.version &&
      previous.origin === page.origin;
    const mcp = isMcpSourceUrl(handle.canonicalUrl);
    if (!mcp) this.pageSlots.commit(resultId);
    this.version += 1;
    handle.pageOrigin = page.origin ?? "direct";
    const source: WebSourceReference = {
      ...entry.chunk.source,
      wasContentFetched: true,
    };
    entry.chunk = {
      ...entry.chunk,
      source,
      text: page.content,
      contentHash: stableId(page.content),
      ...(this.directPages ? { readDirectly: true } : {}),
    };
    entry.citation = { ...formatCitation(source), id: handle.evidenceId };
    entry.page = { finalUrl: page.finalUrl, truncated: page.truncated };
    appendCall(entry.calls, { callId: page.callId, tool: mcp ? "mcp" : "fetch_web_page" });
    const parts: PageParts = {
      head:
        sameVersion && previous.head.length > page.content.length ? previous.head : page.content,
      passages: sameVersion ? previous.passages : [],
      seq: sameVersion ? previous.seq : 0,
      ...(page.version !== undefined ? { version: page.version } : {}),
      storedAt: page.storedAt ?? (sameVersion ? previous.storedAt : undefined),
      ...(page.origin ? { origin: page.origin } : {}),
    };
    const { text, kept } = composePageEvidence(parts, this.evidenceChars(handle, parts));
    parts.passages = kept;
    this.pages.set(handle.evidenceId, parts);
    entry.chunk = { ...entry.chunk, text, contentHash: stableId(text) };
  }

  addWebPassages(
    resultId: string,
    passages: readonly PageExtractCandidate[],
    callId: string,
  ): readonly PageExtract[] {
    const handle = this.handles.get(resultId);
    const entry = handle ? this.entries.get(handle.evidenceId) : undefined;
    const parts = handle ? this.pages.get(handle.evidenceId) : undefined;
    const mcp = handle !== undefined && isMcpSourceUrl(handle.canonicalUrl);
    if (handle && !mcp) this.pageSlots.assertSlotAvailable(resultId);
    if (!handle || !entry || !parts) {
      throw new Error("Registered web page is unavailable.");
    }
    this.version += 1;
    parts.seq += 1;
    const limit = this.evidenceChars(handle, parts);
    const accepted = fitPassages(parts, passages, limit);
    for (const passage of accepted) {
      parts.passages.push({ offset: passage.offset, text: passage.text, seq: parts.seq });
    }
    const { text, kept } = composePageEvidence(parts, limit);
    parts.passages = kept;
    entry.chunk = { ...entry.chunk, text, contentHash: stableId(text) };
    appendCall(entry.calls, { callId, tool: mcp ? "mcp" : "fetch_web_page" });
    return accepted;
  }

  registerComputation(computation: Omit<ComputationRecord, "computationId">): string {
    const computationId = `calc_${this.computationEntries.length + 1}`;
    this.computationEntries.push(cloneValue({ ...computation, computationId }));
    return computationId;
  }

  computations(): readonly ComputationRecord[] {
    return deepFreeze(this.computationEntries.map((entry) => cloneValue(entry)));
  }

  snapshot(): ResearchEvidenceSnapshot {
    if (this.memo?.version === this.version) return this.memo.snapshot;
    const snapshot: ResearchEvidenceSnapshot = {
      evidence: Array.from(this.entries.values(), (entry) => cloneChunk(entry.chunk)),
      citations: Array.from(this.entries.values(), (entry) => cloneValue(entry.citation)),
      provenance: Array.from(this.entries.entries(), ([evidenceId, entry]) => ({
        evidenceId,
        calls: entry.calls.map((call) => ({ ...call })),
        ...(entry.page ? { page: { ...entry.page } } : {}),
      })),
    };
    this.memo = { version: this.version, snapshot: deepFreeze(snapshot) };
    return this.memo.snapshot;
  }

  remainingWebCapacity(): number {
    return this.pageSlots.remaining();
  }

  /**
   * Adds evidence that a resolver already registered in the conversation, under its own
   * alias IDs. Existing entries and web handles stay unchanged and the web capacity is
   * not charged, because the import was admitted and stored before.
   */
  importRegisteredSnapshot(snapshot: ResearchEvidenceSnapshot): void {
    this.version += 1;
    for (const chunk of snapshot.evidence) {
      if (this.entries.has(chunk.id)) continue;
      const citation = snapshot.citations.find((entry) => entry.id === chunk.id);
      const provenance = snapshot.provenance.find((entry) => entry.evidenceId === chunk.id);
      this.entries.set(chunk.id, {
        chunk: cloneChunk(chunk),
        citation: citation
          ? cloneValue(citation)
          : { ...formatCitation(chunk.source), id: chunk.id },
        calls: (provenance?.calls ?? []).map((call) => ({ ...call })),
        ...(provenance?.page ? { page: { ...provenance.page } } : {}),
      });
      if (chunk.source.kind === "web" && chunk.source.wasContentFetched) {
        this.imported.add(chunk.id);
      }
    }
  }

  private importedPage(evidenceId: string): ImportedPage | undefined {
    if (!this.imported.has(evidenceId)) return undefined;
    const text = this.entries.get(evidenceId)?.chunk.text;
    return text === undefined ? undefined : splitPageEvidence(text);
  }

  private restoredParts(
    evidenceId: string,
    page: Parameters<EvidenceRegistry["upgradeWebPage"]>[1],
  ): PageParts | undefined {
    const read = this.importedPage(evidenceId);
    if (!read || !(page.content.startsWith(read.head) || read.head.startsWith(page.content))) {
      return undefined;
    }
    return {
      ...read,
      seq: 0,
      ...(page.version !== undefined ? { version: page.version } : {}),
      storedAt: page.storedAt,
      ...(page.origin ? { origin: page.origin } : {}),
    };
  }

  private evidenceChars(handle: WebHandleEntry, parts: PageParts): number {
    return isMcpSourceUrl(handle.canonicalUrl)
      ? parts.head.length + this.maxPageEvidenceChars
      : this.maxPageEvidenceChars;
  }

  private assertCanRegisterWebResult(fetch: boolean): void {
    if (fetch) this.pageSlots.assertSlotAvailable();
  }

  private uniqueHandle(): string {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const handle = this.createHandle();
      if (handle && !this.handles.has(handle)) {
        return handle;
      }
    }
    throw new Error("Could not allocate a unique web result handle.");
  }
}

export function canonicalizeWebUrl(value: string): string {
  const validated = validatePublicWebUrl(value);
  if (!validated.ok) {
    throw new Error(`Unsafe web URL: ${validated.reason}.`);
  }
  return validated.url;
}

function publicWebResult(entry: WebHandleEntry): RegisteredWebResult {
  return {
    resultId: entry.resultId,
    evidenceId: entry.evidenceId,
    canonicalUrl: entry.canonicalUrl,
  };
}

function appendCall(calls: EvidenceCallProvenance[], call: EvidenceCallProvenance): void {
  if (
    !calls.some((candidate) => candidate.callId === call.callId && candidate.tool === call.tool)
  ) {
    calls.push(call);
  }
}
