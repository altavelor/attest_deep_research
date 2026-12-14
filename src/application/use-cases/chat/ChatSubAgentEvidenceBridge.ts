import type {
  SubAgentEvidenceImportPort,
  SubAgentImportedEvidenceResolver,
  SubAgentImportLookup,
  SubAgentImportRequest,
  SubAgentImportResult,
  SubAgentPreparedImport,
  SubAgentPreparedImportRequest,
  SubAgentPriorEvidenceItem,
} from "@application/ports/subAgent";
import type { ResearchEvidenceSnapshot } from "@application/sources/evidence";
import { validatePublicWebUrl } from "@application/sources/WebUrlPolicy";
import {
  canonicalSourceKey,
  registerConversationEvidence,
  type ConversationEvidenceRevision,
  type ConversationSource,
  type ConversationSourceRegistry,
} from "@core/chat/sourceRegistry";
import {
  accessMarksOf,
  type EvidenceAccess,
  type RetrievedChunk,
  type SourceReference,
} from "@core/model";
import {
  readSubAgentImportItems,
  subAgentAliasOrdinal,
  subAgentAliasPrefix,
  subAgentSessionError,
  SubAgentSessionFailure,
  type ImportedSubAgentEvidenceReference,
  type ImportedSubAgentRunOutcome,
  type SubAgentEvidenceTool,
  type SubAgentImportItem,
  type SubAgentRunSummary,
} from "@core/research";
import { formatCitation } from "@core/retrieval";

export interface ChatSubAgentEvidenceBridgeContext {
  lookup(): SubAgentImportLookup | null;
  serialize<T>(work: () => Promise<T>): Promise<T>;
  readRegistry(): ConversationSourceRegistry;
  writeRegistry(registry: ConversationSourceRegistry): void;
  saveRegistry(registry: ConversationSourceRegistry): Promise<void>;
  readsPagesDirectly?(): boolean;
}

const MAX_PRIOR_ITEMS = 20;
const MAX_PRIOR_ITEM_CHARS = 1_000;

interface LocatedChunk {
  source: ConversationSource;
  revision: ConversationEvidenceRevision;
  chunk: RetrievedChunk;
}

/**
 * Registers prepared child evidence in the chat's conversation source registry and
 * resolves committed imports back into checked evidence. Registration under the chat
 * serializer only adds aliases and never rolls them back; the identity of the import is
 * re-checked before and after every durable save, so a tombstone leaves only orphans.
 */
export class ChatSubAgentEvidenceBridge
  implements SubAgentEvidenceImportPort, SubAgentImportedEvidenceResolver
{
  constructor(private readonly context: ChatSubAgentEvidenceBridgeContext) {}

  commit(request: SubAgentImportRequest): Promise<SubAgentImportResult> {
    const prepared = (request as Partial<SubAgentPreparedImportRequest>).prepared;
    const items = prepared ? checkedItems(prepared.items, prepared.importId) : null;
    if (!prepared || !items || !this.isCurrent(prepared)) return Promise.reject(importFailure());
    return this.context.serialize(async () => {
      if (!this.isCurrent(prepared)) throw importFailure();
      let registry = this.context.readRegistry();
      const missing = items.filter((item) => !locate(registry, item.conversationEvidenceId));
      if (missing.length > 0) {
        const direct = this.context.readsPagesDirectly?.() === true;
        registry = registerMissingItems(
          registry,
          items,
          missing.map((item) => ({
            ...item,
            chunk: { ...item.chunk, ...childAccess(item, direct) },
          })),
        );
        this.context.writeRegistry(registry);
      }
      if (!this.isCurrent(prepared)) throw importFailure();
      if (missing.length > 0 || !prepared.repairOnly) {
        await this.context.saveRegistry(frozenCopy(registry));
      }
      if (!this.isCurrent(prepared)) throw importFailure();
      return { outcome: registeredOutcome(prepared, items, registry) };
    });
  }

  async resolve(outcome: ImportedSubAgentRunOutcome): Promise<ResearchEvidenceSnapshot> {
    const entry = this.context.lookup()?.committed(outcome);
    const items = entry ? checkedItems(entry.evidence, entry.importId) : null;
    if (!entry || !items) throw importFailure();
    const registry = this.context.readRegistry();
    const evidence: RetrievedChunk[] = [];
    const provenance: ResearchEvidenceSnapshot["provenance"][number][] = [];
    for (const alias of entry.aliases) {
      const located = locate(registry, alias.conversationEvidenceId);
      const item = items.find((row) => row.conversationEvidenceId === alias.conversationEvidenceId);
      if (!located || !item || located.revision.id !== alias.conversationRevisionId) {
        throw importFailure();
      }
      evidence.push(structuredClone(located.chunk));
      provenance.push({
        evidenceId: alias.conversationEvidenceId,
        calls: item.calls.map((call) => ({ ...call })),
      });
    }
    return frozenCopy({
      evidence,
      citations: evidence.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
      provenance,
    });
  }

  /**
   * Resolves the references of earlier committed imports into at most twenty redacted
   * evidence items of at most one thousand characters each using the committed source and revision.
   */
  priorEvidenceItems(
    references: readonly ImportedSubAgentEvidenceReference[],
    redact: (text: string) => string,
    origin: { importId: string; runId: string; sessionId: string },
  ): SubAgentPriorEvidenceItem[] {
    if (references.length === 0) return [];
    const entry = this.context.lookup()?.committed({
      importId: origin.importId,
      run: { subAgentRunId: origin.runId },
    });
    if (!entry || entry.sessionId !== origin.sessionId) return [];
    const items = checkedItems(entry.evidence, entry.importId);
    if (!items) return [];
    const registry = this.context.readRegistry();
    return references.slice(-MAX_PRIOR_ITEMS).flatMap((reference) => {
      if (
        reference?.subAgentSessionId !== origin.sessionId ||
        reference.subAgentRunId !== origin.runId
      ) {
        return [];
      }
      const item = items.find(
        (candidate) => candidate.conversationEvidenceId === reference.conversationEvidenceId,
      );
      const located = locate(registry, reference.conversationEvidenceId);
      if (!item || !located || !matchesPriorReference(reference, item, located)) return [];
      const { source, text } = item.chunk;
      return [
        {
          id: reference.conversationEvidenceId,
          source,
          text: redact(text).slice(0, MAX_PRIOR_ITEM_CHARS),
          tool: priorTool(source),
          collectedAt: item.collectedAt,
        },
      ];
    });
  }

  private isCurrent(prepared: SubAgentPreparedImport): boolean {
    return this.context.lookup()?.isCurrent(prepared) === true;
  }
}

function matchesPriorReference(
  reference: ImportedSubAgentEvidenceReference,
  item: SubAgentImportItem,
  located: LocatedChunk,
): boolean {
  const { source } = item.chunk;
  return (
    reference.subAgentEvidenceId === item.subAgentEvidenceId &&
    reference.collectedAt === item.collectedAt &&
    reference.attempt === item.attempt &&
    reference.incomplete === item.incomplete &&
    reference.conversationSourceId === located.source.id &&
    reference.conversationRevisionId === located.revision.id &&
    located.source.identity.kind === source.kind &&
    located.source.identity.canonicalKey === canonicalSourceKey(source) &&
    located.chunk.text === item.chunk.text
  );
}

/**
 * Tells how the child read the evidence it collected itself; carried evidence was marked when its
 * own run imported it.
 */
function childAccess(item: SubAgentImportItem, directPages: boolean): EvidenceAccess {
  if (subAgentAliasOrdinal(item.subAgentEvidenceId) !== null) return {};
  const { source } = item.chunk;
  const readPage = source.kind === "web" && source.wasContentFetched;
  const tools = item.calls.map((call) => call.tool);
  return accessMarksOf({
    ...(tools.some((tool) => tool === "read_note" || tool === "get_active_note") ||
    (directPages && readPage)
      ? { readDirectly: true }
      : {}),
    ...(tools.includes("search_index") ? { readFromVaultIndex: true } : {}),
  });
}

/** Registers carried excerpts separately from fresh or differing evidence of the same source. */
function registerMissingItems(
  registry: ConversationSourceRegistry,
  items: readonly SubAgentImportItem[],
  missing: readonly SubAgentImportItem[],
): ConversationSourceRegistry {
  const identity = ({ chunk: { source } }: SubAgentImportItem) =>
    `${source.kind}:${canonicalSourceKey(source)}`;
  const carried = (item: SubAgentImportItem) =>
    subAgentAliasOrdinal(item.subAgentEvidenceId) !== null;
  const separateIdentities = new Set(items.filter((item) => !carried(item)).map(identity));
  const carriedItems = items.filter(carried);
  const carriedText = new Map<string, string>();
  for (const item of carriedItems) {
    const key = identity(item);
    const previous = carriedText.get(key);
    if (previous !== undefined && previous !== item.chunk.text) separateIdentities.add(key);
    carriedText.set(key, item.chunk.text);
  }
  const separateAliases = new Set(
    carriedItems
      .filter((item) => separateIdentities.has(identity(item)))
      .map((item) => item.conversationEvidenceId),
  );
  const ordinary: SubAgentImportItem[] = [];
  let updated = registry;
  for (const item of missing) {
    if (separateAliases.has(item.conversationEvidenceId)) {
      updated = registerConversationEvidence(updated, [item.chunk], item.collectedAt).registry;
    } else {
      ordinary.push(item);
    }
  }
  if (ordinary.length === 0) return updated;
  return registerConversationEvidence(
    updated,
    ordinary.map((item) => item.chunk),
    ordinary
      .map((item) => item.collectedAt)
      .sort()
      .at(-1)!,
    separateAliases,
  ).registry;
}

function registeredOutcome(
  prepared: SubAgentPreparedImport,
  items: readonly SubAgentImportItem[],
  registry: ConversationSourceRegistry,
): ImportedSubAgentRunOutcome {
  const evidence: ImportedSubAgentEvidenceReference[] = [];
  for (const item of items) {
    const located = locate(registry, item.conversationEvidenceId);
    if (!located) throw importFailure();
    evidence.push({
      conversationEvidenceId: item.conversationEvidenceId,
      conversationSourceId: located.source.id,
      conversationRevisionId: located.revision.id,
      subAgentEvidenceId: item.subAgentEvidenceId,
      subAgentSessionId: prepared.sessionId,
      subAgentRunId: prepared.runId,
      collectedAt: item.collectedAt,
      attempt: item.attempt,
      incomplete: item.incomplete,
    });
  }
  return {
    run: { subAgentRunId: prepared.runId } as SubAgentRunSummary,
    answerText: prepared.answerText,
    evidence,
    importId: prepared.importId,
  };
}

function priorTool(source: SourceReference): SubAgentEvidenceTool {
  if (source.kind === "web") return source.wasContentFetched ? "fetch_web_page" : "search_web";
  return source.kind === "markdown" ? "read_note" : "search_index";
}

function checkedItems(values: readonly unknown[], importId: string): SubAgentImportItem[] | null {
  return readSubAgentImportItems(
    values as Parameters<typeof readSubAgentImportItems>[0],
    subAgentAliasPrefix(importId),
    publicWebUrl,
  );
}

function publicWebUrl(url: string): string | null {
  const validated = validatePublicWebUrl(url);
  return validated.ok ? validated.url : null;
}

function locate(registry: ConversationSourceRegistry, chunkId: string): LocatedChunk | null {
  for (const source of registry.sources) {
    for (const revision of source.revisions) {
      const chunk = revision.chunks.find((candidate) => candidate.id === chunkId);
      if (chunk) return { source, revision, chunk };
    }
  }
  return null;
}

function frozenCopy<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

function importFailure(): SubAgentSessionFailure {
  return new SubAgentSessionFailure(subAgentSessionError("import-failed"));
}
