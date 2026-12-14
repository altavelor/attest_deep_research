import { isSubAgentTool } from "@core/conversation";
import {
  ChatMessage,
  ChatToolCall,
  isWebFetchTool,
  ModelToolOutput,
  ToolEvent,
  WEB_SEARCH_TOOL,
} from "@core/agent";
import { ToolCallDiagnostic } from "@core/diagnostics";
import { ToolManager } from "@application/tools/ToolManager";
import {
  resolveLabelFromResult,
  resolveResultSummary,
  toolCallChainLabel,
} from "@application/research/toolCallLabel";
import {
  CachedExecution,
  contentBearingTool,
  pageStateTool,
  extractEvidenceIds,
  launchParallelToolPool,
  uncachedTool,
  normalizedCallKey,
  searchTool,
  serializeExecution,
  stableJson,
} from "./thinkingToolExecution";

const PREVIEW_CHARS = 600;
export const SYNTHESIS_TOOL_STUB =
  "[omitted: stop calling tools — answer from the evidence already gathered]";

export const RESULT_BUDGET_STUB =
  "[omitted: the tool output budget of this run is spent, so this result was not shown to you; " +
  "answer from the evidence already gathered]";

export const SEARCH_BUDGET_STUB =
  '{"ok":false,"error":{"code":"search-budget-exhausted","message":"The search budget for ' +
  "this task is spent. Answer from the evidence already gathered; where it leaves a point " +
  'open, state what is not known about the subject.","retryable":false}}';

export interface ThinkingToolRoundExecutorOptions {
  tools: ToolManager;
  signal?: AbortSignal;
  maxResultChars: number;
  maxParallelSubAgents: number;
  maxParallelToolCalls: number;
  maxSearchCalls?: number;
  onToolCall?(
    id: string,
    name: string,
    label: string,
    round: number,
    args?: Record<string, unknown>,
  ): void;
  onToolResult?(
    id: string,
    ok: boolean,
    resolvedLabel?: string,
    resultSummary?: string,
    resultJson?: string,
  ): void;
  onToolEvent?(callId: string, event: ToolEvent): void;
}

export interface ThinkingToolRoundResult {
  toolMessages: ChatMessage[];
  toolOutputs: ModelToolOutput[];
  noProgress: boolean;
}

/** Executes one round of tool calls while retaining cache, budget, and diagnostics for the run. */
export class ThinkingToolRoundExecutor {
  private readonly cache = new Map<string, CachedExecution>();
  private readonly pageResults = new Map<string, string>();
  private readonly mandatoryFailures = new Map<string, boolean>();
  private readonly seenEvidenceIds = new Set<string>();
  private readonly callDiagnostics: ToolCallDiagnostic[] = [];
  private totalCallsCount = 0;
  private duplicateCallsCount = 0;
  private totalResultCharsCount = 0;
  private searchCallsCount = 0;
  private budgetExhausted = false;

  constructor(private readonly options: ThinkingToolRoundExecutorOptions) {}

  get diagnostics(): ToolCallDiagnostic[] {
    return this.callDiagnostics;
  }

  get totalCalls(): number {
    return this.totalCallsCount;
  }

  get duplicateCalls(): number {
    return this.duplicateCallsCount;
  }

  get totalResultChars(): number {
    return this.totalResultCharsCount;
  }

  get isBudgetExhausted(): boolean {
    return this.budgetExhausted;
  }

  get searchCalls(): number {
    return this.searchCallsCount;
  }

  mandatoryFailure(name: string): boolean | undefined {
    return this.mandatoryFailures.get(name);
  }

  async execute(options: {
    calls: ChatToolCall[];
    round: number;
    phase: "bootstrap" | "repair" | "research";
    repairTool?: string;
    requiredTools: Set<string>;
    satisfiedTools: Set<string>;
    continuation: boolean;
    forceSynthesis: boolean;
  }): Promise<ThinkingToolRoundResult> {
    const toolMessages: ChatMessage[] = [];
    const toolOutputs: ModelToolOutput[] = [];
    const runnable: ChatToolCall[] = [];
    let stubbedForSearchBudget = false;
    const spentCallIds = new Set<string>();
    for (const call of options.calls) {
      if (options.forceSynthesis) {
        this.recordStubbedCall(call, SYNTHESIS_TOOL_STUB, options.round);
        this.totalCallsCount += 1;
        this.appendToolResult(
          call.id,
          SYNTHESIS_TOOL_STUB,
          options.continuation,
          toolMessages,
          toolOutputs,
        );
        continue;
      }
      const budgetedSearch = this.countsAsSearch(call.name);
      const budgetSpent = budgetedSearch && this.searchBudgetSpent();
      if (budgetSpent && call.name !== WEB_SEARCH_TOOL) {
        stubbedForSearchBudget = true;
        this.recordStubbedCall(call, SEARCH_BUDGET_STUB, options.round);
        this.totalCallsCount += 1;
        this.appendToolResult(
          call.id,
          SEARCH_BUDGET_STUB,
          options.continuation,
          toolMessages,
          toolOutputs,
        );
        continue;
      }
      if (budgetedSearch) {
        this.searchCallsCount += 1;
      }
      if (budgetSpent) spentCallIds.add(call.id);
      runnable.push(call);
    }
    if (runnable.length === 0) {
      return { toolMessages, toolOutputs, noProgress: stubbedForSearchBudget };
    }

    for (const call of runnable) {
      const label = toolCallChainLabel(call.name, call.arguments);
      this.options.onToolCall?.(call.id, call.name, label, options.round, call.arguments);
    }
    const toolPool = launchParallelToolPool(
      runnable,
      this.cache,
      this.options.tools,
      this.options.signal,
      (id, event) => this.options.onToolEvent?.(id, event),
      this.options.maxParallelSubAgents,
      this.options.maxParallelToolCalls,
      spentCallIds,
      options.round,
    );

    let roundDuplicates = 0;
    let roundHadEvidence = false;
    let roundNewEvidence = false;
    let roundFetchedContent = false;
    let roundAttemptedSearch = false;
    for (const call of runnable) {
      this.totalCallsCount += 1;
      const key = normalizedCallKey(call);
      const cachedExecution = this.cache.get(key);
      const retryMandatory =
        options.phase === "repair" &&
        call.name === options.repairTool &&
        cachedExecution?.ok === false &&
        cachedExecution.retryable;
      const bypassCache = uncachedTool(call.name) || this.readsPages(call.name);
      const cacheHit = !!cachedExecution && !retryMandatory && !bypassCache;
      let execution: CachedExecution;
      let capacityRefused = false;
      if (cacheHit) {
        execution = cachedExecution;
        this.duplicateCallsCount += 1;
        roundDuplicates += 1;
      } else {
        const pooled = toolPool.get(call.id);
        const raw = pooled
          ? await pooled
          : await this.options.tools.execute(call, {
              round: options.round,
              signal: this.options.signal,
              emit: (event) => this.options.onToolEvent?.(call.id, event),
              ...(spentCallIds.has(call.id) ? { searchBudgetSpent: true } : {}),
            });
        execution = serializeExecution(raw);
        capacityRefused = !raw.ok && raw.error.code === "web-result-capacity";
        if (!bypassCache && !capacityRefused && !spentCallIds.has(call.id)) {
          this.cache.set(key, execution);
        }
      }

      const comparePageResult =
        pageStateTool(call.name) || this.readsPages(call.name) || capacityRefused;
      const repeatedPageResult =
        comparePageResult && this.pageResults.get(key) === execution.result;
      if (comparePageResult) this.pageResults.set(key, execution.result);
      else this.pageResults.delete(key);
      if (repeatedPageResult) {
        this.duplicateCallsCount += 1;
        roundDuplicates += 1;
      }

      this.recordExecution({
        call,
        execution,
        round: options.round,
        requiredTools: options.requiredTools,
        satisfiedTools: options.satisfiedTools,
      });
      if (this.totalResultCharsCount + execution.result.length > this.options.maxResultChars) {
        this.budgetExhausted = true;
      }
      const transcriptResult = this.budgetExhausted ? RESULT_BUDGET_STUB : execution.result;
      this.totalResultCharsCount += transcriptResult.length;
      this.appendToolResult(
        call.id,
        transcriptResult,
        options.continuation,
        toolMessages,
        toolOutputs,
      );

      if (!cacheHit && !repeatedPageResult && execution.ok && this.returnsContent(call.name)) {
        roundFetchedContent = true;
      }
      if (execution.ok && searchTool(call.name)) {
        roundAttemptedSearch = true;
      }
      const evidenceIds = extractEvidenceIds(execution.result);
      if (evidenceIds.length > 0) {
        roundHadEvidence = true;
        for (const id of evidenceIds) {
          if (!this.seenEvidenceIds.has(id)) {
            roundNewEvidence = true;
            this.seenEvidenceIds.add(id);
          }
        }
      }
    }

    const allDuplicates = roundDuplicates === runnable.length;
    const searchedWithoutNewEvidence =
      (roundHadEvidence || roundAttemptedSearch) && !roundNewEvidence && !roundFetchedContent;
    return {
      toolMessages,
      toolOutputs,
      noProgress:
        stubbedForSearchBudget ||
        (runnable.length > 0 && (allDuplicates || searchedWithoutNewEvidence)),
    };
  }

  private readsPages(name: string): boolean {
    return this.options.tools.pageScope(name) !== undefined;
  }

  private returnsContent(name: string): boolean {
    return contentBearingTool(name) || this.readsPages(name);
  }

  /** A search of stored pages alone spends no search budget, as it sends no request out. */
  private countsAsSearch(name: string): boolean {
    return searchTool(name) && this.options.tools.pageScope(name) !== "pages";
  }

  private searchBudgetSpent(): boolean {
    return (
      this.options.maxSearchCalls !== undefined &&
      this.searchCallsCount >= this.options.maxSearchCalls
    );
  }

  /**
   * Records a call answered with a stub in the diagnostics. A call refused because the answer is
   * due is kept out of the visible chain, since it is not a failure the reader can act on.
   */
  private recordStubbedCall(call: ChatToolCall, result: string, round: number): void {
    if (result !== SYNTHESIS_TOOL_STUB) {
      const label = toolCallChainLabel(call.name, call.arguments);
      this.options.onToolCall?.(call.id, call.name, label, round, call.arguments);
      this.options.onToolResult?.(call.id, false, undefined, undefined, result);
    }
    this.totalResultCharsCount += result.length;
    const stubReason =
      result === SEARCH_BUDGET_STUB ? "search-budget-exhausted" : "synthesis-forced";
    this.callDiagnostics.push({
      id: call.id,
      name: call.name,
      status: "failed",
      arguments: call.arguments,
      resultPreview: result.slice(0, PREVIEW_CHARS),
      resultBytes: result.length,
      round,
      reason: stubReason,
      errorCode: stubReason,
    });
  }

  private recordExecution(options: {
    call: ChatToolCall;
    execution: CachedExecution;
    round: number;
    requiredTools: Set<string>;
    satisfiedTools: Set<string>;
  }): void {
    const { call, execution } = options;
    const resolvedLabel = resolveLabelFromResult(call.name, execution.result);
    const resultSummary = resolveResultSummary(call.name, execution.result);
    this.options.onToolResult?.(
      call.id,
      execution.ok,
      resolvedLabel,
      resultSummary,
      execution.result,
    );
    if (execution.ok && options.requiredTools.has(call.name)) {
      options.satisfiedTools.add(call.name);
    }
    if (!execution.ok && options.requiredTools.has(call.name)) {
      this.mandatoryFailures.set(call.name, execution.retryable);
    }
    const key = normalizedCallKey(call);
    this.callDiagnostics.push({
      id: call.id,
      name: call.name,
      status: execution.ok ? "success" : "failed",
      arguments: call.arguments,
      resultPreview: isSubAgentTool(call.name)
        ? "[withheld sub-agent output]"
        : isWebFetchTool(call.name)
          ? (resultSummary ?? "[redacted tool content]")
          : this.returnsContent(call.name)
            ? "[redacted tool content]"
            : execution.result.slice(0, PREVIEW_CHARS),
      resultBytes: execution.result.length,
      round: options.round,
      ...(this.cache.get(key) === execution &&
      this.callDiagnostics.some((item) => normalizedDiagnosticKey(item) === key)
        ? { reason: "duplicate-result-reused" }
        : {}),
      ...execution.failure,
      ...(execution.diagnostic ? { metadata: execution.diagnostic } : {}),
    });
  }

  private appendToolResult(
    callId: string,
    content: string,
    continuation: boolean,
    toolMessages: ChatMessage[],
    toolOutputs: ModelToolOutput[],
  ): void {
    if (continuation) {
      toolOutputs.push({ callId, output: content });
    } else {
      toolMessages.push({ role: "tool", content, toolCallId: callId });
    }
  }
}

function normalizedDiagnosticKey(diagnostic: ToolCallDiagnostic): string {
  return `${diagnostic.name}:${stableJson(diagnostic.arguments)}`;
}
