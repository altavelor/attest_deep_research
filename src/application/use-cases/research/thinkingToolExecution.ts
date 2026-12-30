import {
  ChatToolCall,
  PageToolScope,
  ToolEvent,
  ToolExecution as ResearchToolExecution,
  ToolFailureFields,
  toolExecutionPayload,
  toolFailureFields,
} from "@core/agent";
import {
  DOWNLOAD_DOCUMENT_TOOL,
  FETCH_IMAGES_TOOL,
  SAVE_VAULT_IMAGE_TOOL,
  FIND_IN_PAGES_TOOL,
  READ_INDEX_CHUNK_TOOL,
  READ_INDEX_SECTION_TOOL,
  READ_PAGE_RANGE_TOOL,
  SUB_AGENT_RESULT_TOOL,
  SUB_AGENT_TOOL,
  SUB_AGENT_WAIT_TOOL,
  WEB_FETCH_TOOL,
  WEB_PAGE_LINKS_TOOL,
  WEB_LOAD_TOOL,
} from "@core/agent";
import { isMcpToolName } from "@core/mcp";
import { ToolManager } from "@application/tools/ToolManager";
import { ConcurrencyLimiter } from "@shared";

export interface CachedExecution {
  ok: boolean;
  retryable: boolean;
  result: string;
  diagnostic?: Record<string, unknown>;
  failure?: ToolFailureFields;
}

export function serializeExecution(execution: ResearchToolExecution<unknown>): CachedExecution {
  return {
    ok: execution.ok,
    retryable: execution.ok ? false : execution.error.retryable,
    result: JSON.stringify(toolExecutionPayload(execution)),
    ...(execution.diagnostic ? { diagnostic: execution.diagnostic } : {}),
    ...(execution.ok
      ? {}
      : { failure: toolFailureFields(execution.error.code, execution.error.details) }),
  };
}

export function normalizedCallKey(call: Pick<ChatToolCall, "name" | "arguments">): string {
  return `${call.name}:${stableJson(canonicalArguments(call))}`;
}

function canonicalArguments(
  call: Pick<ChatToolCall, "name" | "arguments">,
): Record<string, unknown> {
  const args = call.arguments;
  if (call.name !== "search_web" || typeof args.query !== "string" || args.queries !== undefined) {
    return args;
  }
  const { query, ...rest } = args;
  return { ...rest, queries: [query] };
}

export function extractEvidenceIds(result: string): string[] {
  const ids: string[] = [];
  const pattern = /"(?:evidenceId|chunkId)"\s*:\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(result)) !== null) ids.push(match[1]);
  return ids;
}

export function contentBearingTool(name: string): boolean {
  return name === "read_note" || name === "get_active_note" || pageStateTool(name);
}

export function pageStateTool(name: string): boolean {
  return (
    name === WEB_FETCH_TOOL ||
    name === WEB_LOAD_TOOL ||
    name === FIND_IN_PAGES_TOOL ||
    name === READ_PAGE_RANGE_TOOL
  );
}

export function searchTool(name: string): boolean {
  return name === "search_web" || name === "search_index";
}

/** Tells whether a result carries read text, as every result of a tool over stored pages does. */
export function returnsContent(name: string, scope?: PageToolScope): boolean {
  return contentBearingTool(name) || scope !== undefined;
}

/** A page search counts as progress only by the new evidence it brings, a page read always does. */
export function fetchesContent(name: string, scope?: PageToolScope): boolean {
  return (
    contentBearingTool(name) ||
    (scope !== undefined && (name === READ_INDEX_CHUNK_TOOL || name === READ_INDEX_SECTION_TOOL))
  );
}

/** A search of stored pages alone spends no search budget, as it sends no request out. */
export function countsAsSearch(name: string, scope?: PageToolScope): boolean {
  return searchTool(name) && scope !== "pages";
}

export function launchParallelToolPool(
  calls: ChatToolCall[],
  cache: Map<string, CachedExecution>,
  tools: ToolManager,
  signal: AbortSignal | undefined,
  onToolEvent: (id: string, event: ToolEvent) => void,
  subAgentLimit: number,
  toolLimit: number,
  spentCallIds: ReadonlySet<string>,
  round?: number,
): Map<string, Promise<ResearchToolExecution<unknown>>> {
  const subAgentLimiter = new ConcurrencyLimiter(subAgentLimit);
  const toolLimiter = new ConcurrencyLimiter(toolLimit);
  const pool = new Map<string, Promise<ResearchToolExecution<unknown>>>();
  const launchedByKey = new Map<string, Promise<ResearchToolExecution<unknown>>>();
  for (const call of calls) {
    if (!parallelSafeTool(call.name)) continue;
    const key = normalizedCallKey(call);
    if (cache.has(key)) continue;
    const limiter = call.name === SUB_AGENT_TOOL ? subAgentLimiter : toolLimiter;
    const promise =
      launchedByKey.get(key) ??
      limiter.run(() =>
        tools.execute(call, {
          ...(round !== undefined ? { round } : {}),
          signal,
          emit: (event) => onToolEvent(call.id, event),
          ...(spentCallIds.has(call.id) ? { searchBudgetSpent: true } : {}),
        }),
      );
    launchedByKey.set(key, promise);
    pool.set(call.id, promise);
  }
  return pool;
}

/** True for tools whose answer changes over time, so a repeated call is never served from the cache. */
export function uncachedTool(name: string): boolean {
  return (
    mutationTool(name) ||
    pageStateTool(name) ||
    name === FETCH_IMAGES_TOOL ||
    name === WEB_PAGE_LINKS_TOOL ||
    isMcpToolName(name) ||
    name === SUB_AGENT_RESULT_TOOL ||
    name === SUB_AGENT_WAIT_TOOL
  );
}

export function mutationTool(name: string): boolean {
  return (
    name === "create_note" ||
    name === "update_note" ||
    name === "delete_note" ||
    name === SAVE_VAULT_IMAGE_TOOL
  );
}

export function stableJson(value: Record<string, unknown>): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

function parallelSafeTool(name: string): boolean {
  return !mutationTool(name) && !isMcpToolName(name) && name !== DOWNLOAD_DOCUMENT_TOOL;
}
