import { stableId } from "@adapters/extractors/common";
import { formatCitation } from "@core/retrieval";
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
  MIN_READ_RANGE_CHARS,
  trimToBoundary,
  type PageExtract,
  type PageExtractCandidate,
} from "@core/web";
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
}

export const DEFAULT_MAX_OPENED_WEB_PAGES = 25;
const PASSAGE_SEPARATOR_CHARS = 40;

interface PagePart {
  offset: number;
  text: string;
  seq: number;
}

interface PageParts {
  generation: number;
  head: string;
  passages: PagePart[];
  seq: number;
  version?: string;
  storedAt?: string;
  origin?: "search-provider";
}

/**
 * Registers one answer's evidence under stable IDs and web handles. Listed hits are unbounded; opened
 * pages share a fixed number of slots.
 */
export class ResearchEvidenceRegistry implements EvidenceRegistry, ComputationRecorder {
  private readonly createHandle: () => string;
  private readonly now: () => Date;
  private readonly pageSlots: WebPageSlots;
  private readonly providerTexts = new ProviderTextStore();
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
      return evidenceId;
    }

    const registeredChunk = cloneChunk({ ...chunk, id: evidenceId });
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
      return input.evidenceId;
    }
    const chunk: RetrievedChunk = {
      id: input.evidenceId,
      source: cloneValue(input.source),
      text: input.content,
      contentHash: stableId(input.content),
      score: 1,
    };
    this.entries.set(input.evidenceId, {
      chunk,
      citation: { ...formatCitation(chunk.source), id: chunk.id },
      calls: [call],
    });
    return input.evidenceId;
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
    this.entries.set(evidenceId, {
      chunk,
      citation: { ...formatCitation(source), id: evidenceId },
      calls: [call],
    });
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
    if (!current) return allowRefresh;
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

  webPageGeneration(resultId: string): number {
    const evidenceId = this.handles.get(resultId)?.evidenceId;
    return evidenceId ? (this.pages.get(evidenceId)?.generation ?? 0) : 0;
  }

  upgradeWebPage(
    resultId: string,
    page: Parameters<EvidenceRegistry["upgradeWebPage"]>[1],
    expectedGeneration?: number,
  ): boolean {
    const handle = this.handles.get(resultId);
    if (!handle) {
      throw new Error("Unknown web result handle.");
    }
    const entry = this.entries.get(handle.evidenceId);
    if (!entry || entry.chunk.source.kind !== "web") {
      throw new Error("Registered web evidence is unavailable.");
    }

    const previous = this.pages.get(handle.evidenceId);
    const sameVersion =
      page.version !== undefined &&
      previous?.version === page.version &&
      previous.origin === page.origin;
    if (
      expectedGeneration !== undefined &&
      expectedGeneration !== (previous?.generation ?? 0) &&
      !sameVersion
    )
      return false;

    this.pageSlots.commit(resultId);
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
    };
    entry.citation = { ...formatCitation(source), id: handle.evidenceId };
    entry.page = { finalUrl: page.finalUrl, truncated: page.truncated };
    appendCall(entry.calls, { callId: page.callId, tool: "fetch_web_page" });
    const parts: PageParts = {
      generation: sameVersion ? previous.generation : this.version,
      head:
        sameVersion && previous.head.length > page.content.length ? previous.head : page.content,
      passages: sameVersion ? previous.passages : [],
      seq: sameVersion ? previous.seq : 0,
      ...(page.version !== undefined ? { version: page.version } : {}),
      storedAt: page.storedAt ?? (sameVersion ? previous.storedAt : undefined),
      ...(page.origin ? { origin: page.origin } : {}),
    };
    const { text, kept } = composePageEvidence(parts);
    parts.passages = kept;
    this.pages.set(handle.evidenceId, parts);
    entry.chunk = { ...entry.chunk, text, contentHash: stableId(text) };
    return true;
  }

  addWebPassages(
    resultId: string,
    passages: readonly PageExtractCandidate[],
    callId: string,
  ): readonly PageExtract[] {
    const handle = this.handles.get(resultId);
    const entry = handle ? this.entries.get(handle.evidenceId) : undefined;
    const parts = handle ? this.pages.get(handle.evidenceId) : undefined;
    if (handle) this.pageSlots.assertSlotAvailable(resultId);
    if (!entry || !parts) {
      throw new Error("Registered web page is unavailable.");
    }
    this.version += 1;
    parts.seq += 1;
    const accepted = fitPassages(parts, passages);
    for (const passage of accepted) {
      parts.passages.push({ offset: passage.offset, text: passage.text, seq: parts.seq });
    }
    const { text, kept } = composePageEvidence(parts);
    parts.passages = kept;
    entry.chunk = { ...entry.chunk, text, contentHash: stableId(text) };
    appendCall(entry.calls, { callId, tool: "fetch_web_page" });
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
    }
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

/**
 * Returns the passages that still fit the evidence of the page next to what it already holds, the
 * last one cut to the room left. A merged passage gives its highest-ranked hit the room first.
 */
function fitPassages(parts: PageParts, passages: readonly PageExtractCandidate[]): PageExtract[] {
  const budget = MAX_PAGE_EVIDENCE_CHARS - parts.head.length;
  const accepted: PageExtract[] = [];
  let held: PagePart[] = parts.passages.map((part) => ({ ...part }));
  const admit = ({ offset, text }: PageExtract, allowCut: boolean): PageExtract | undefined => {
    if (text.length === 0) return undefined;
    const tail = trimToTail({ offset, text, seq: 0 }, parts.head.length);
    if (!tail) return { offset, text };
    const skipped = tail.offset - offset;
    const room = budget - partsSize(held) - PASSAGE_SEPARATOR_CHARS;
    const cut = allowCut && room >= MIN_READ_RANGE_CHARS ? trimToBoundary(tail.text, room) : 0;
    for (const length of [tail.text.length, cut >= MIN_READ_RANGE_CHARS ? cut : 0]) {
      const kept = tail.text.slice(0, length);
      if (kept.length === 0) continue;
      const next = mergeParts([...held, { ...tail, text: kept }]);
      if (partsSize(next) > budget) continue;
      held = next;
      return { offset, text: text.slice(0, skipped + kept.length) };
    }
    return undefined;
  };

  for (const passage of passages) {
    const { preferred } = passage;
    const kept = admit(passage, !preferred) ?? (preferred && admit(preferred, true));
    if (kept) accepted.push(kept);
  }
  return accepted;
}

/**
 * Builds the evidence text of a page from its head and the passages returned to the model: the
 * newest passages first until the evidence cap, merged where they overlap, in reading order.
 */
function composePageEvidence(parts: PageParts): { text: string; kept: PagePart[] } {
  const budget = MAX_PAGE_EVIDENCE_CHARS - parts.head.length;
  const newest = [...parts.passages]
    .map((part) => trimToTail(part, parts.head.length))
    .filter((part): part is PagePart => part !== null)
    .sort((a, b) => b.seq - a.seq);
  let chosen: PagePart[] = [];
  for (const part of newest) {
    const next = mergeParts([...chosen, part]);
    if (partsSize(next) <= budget) chosen = next;
    else if (chosen.length === 0)
      chosen = [
        { ...part, text: part.text.slice(0, Math.max(0, budget - PASSAGE_SEPARATOR_CHARS)) },
      ];
  }
  const kept = mergeParts(chosen);
  const [first, ...rest] = kept;
  const joined = first?.offset === parts.head.length;
  const marked = (part: PagePart): string => `\n\n[… offset ${part.offset} …]\n${part.text}`;
  return {
    text: `${parts.head}${first ? (joined ? first.text : marked(first)) : ""}${rest.map(marked).join("")}`,
    kept,
  };
}

function trimToTail(part: PagePart, headChars: number): PagePart | null {
  const end = part.offset + part.text.length;
  if (end <= headChars) return null;
  return part.offset >= headChars
    ? part
    : { ...part, offset: headChars, text: part.text.slice(headChars - part.offset) };
}

function mergeParts(parts: readonly PagePart[]): PagePart[] {
  const merged: PagePart[] = [];
  for (const part of [...parts].sort((a, b) => a.offset - b.offset)) {
    const last = merged.at(-1);
    if (last && part.offset <= last.offset + last.text.length) {
      const overlap = last.offset + last.text.length - part.offset;
      merged[merged.length - 1] = {
        ...last,
        text: last.text + part.text.slice(overlap),
        seq: Math.max(last.seq, part.seq),
      };
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

function partsSize(parts: readonly PagePart[]): number {
  return parts.reduce((total, part) => total + part.text.length + PASSAGE_SEPARATOR_CHARS, 0);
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

function cloneChunk(chunk: RetrievedChunk): RetrievedChunk {
  return cloneValue(chunk);
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}
