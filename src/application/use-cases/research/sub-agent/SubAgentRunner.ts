import {
  CATALOGUE_TOOL_NAMES,
  ChatMessage,
  INDEX_SEARCH_TOOL,
  ModelRoundProvider,
  PageToolSet,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
} from "@core/agent";
import type { ToolCallDiagnostic } from "@core/diagnostics";
import { ResearchExecutionPolicy } from "@core/research";
import { hostAllowed } from "@core/web";
import {
  buildSubAgentFraming,
  buildThinkingResearchMessages,
  delegatedPageQuestion,
} from "@core/research";
import {
  expandShortWebCitations,
  selectRunEvidence,
  summarizeUnreadWebEvidence,
  type ResearchEvidenceSnapshot,
} from "@application/sources";
import { SearchProvider, type SearchProviderResult } from "@application/ports/web";
import { ResearchToolsetFactory, ResearchToolsetOptions } from "@application/research/toolPorts";
import {
  SUB_AGENT_PHASE,
  SUB_AGENT_TOOL_END,
  SUB_AGENT_TOOL_START,
  SubAgentLogEvent,
  SubAgentLogger,
  SubAgentPort,
  SubAgentRunInput,
  SubAgentRunResult,
  SubAgentTelemetry,
} from "@application/research/subAgentPort";
import { ThinkingResearchRunner } from "../ThinkingResearchRunner";
import { searchTool } from "../thinkingToolExecution";
import { citationReviewMessage } from "./citationReview";
import { forcedAnswerExcerpts } from "./forcedAnswerExcerpts";
import { looksLikeLeakedToolCall } from "./leakedToolCallMarkup";
import { synthesizeBoundedAnswer, type ForcedAnswer } from "../forcedAnswerSynthesis";
import { trackWebSourceSelections } from "./webSourceTelemetry";

export interface SubAgentRunnerDeps {
  toolsetFactory: ResearchToolsetFactory;

  searchProvider?: SearchProvider;

  modelRound: ModelRoundProvider;
  scopeModelRound?: (provider: ModelRoundProvider, sessionId?: string) => ModelRoundProvider;
  model: string;
  temperature?: number;
  maxTokens?: number;
  reasoning?: { enabled: boolean; effort?: string; summary: "off" | "auto" };

  maxRounds?: number;
  maxResultChars?: number;
  maxSearches?: number;

  logger?: SubAgentLogger;
}

const OTHER_TOOLS = "other";
const DEFAULT_MAX_ROUNDS = 12;
const DEFAULT_MAX_SEARCHES = 8;
const DEFAULT_MAX_RESULT_CHARS = 30_000;
const SEARCH_BUDGET_REJECTION = "search-budget-exhausted";
export const CITATION_REVIEW_MIN_ROUNDS_LEFT = 3;

const SUB_AGENT_POLICY: ResearchExecutionPolicy = Object.freeze({
  strategy: "thinking",
  reason: "thinking-eligible",
  requiredTools: Object.freeze([] as string[]),
  bootstrapChoice: Object.freeze({ type: "auto" as const }),
  parallelToolCalls: true,
  supportsSpecificChoice: false,
});

export class SubAgentRunner implements SubAgentPort {
  constructor(private readonly deps: SubAgentRunnerDeps) {}

  async run(input: SubAgentRunInput): Promise<SubAgentRunResult> {
    const baseToolsetOptions: ResearchToolsetOptions = input.toolContext ?? {
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: this.deps.searchProvider !== undefined,
        noteMutationAccess: false,
      },
      searchProvider: this.deps.searchProvider,
    };
    const maxResultChars =
      input.budget?.maxResultChars ?? this.deps.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS;
    const allowedHosts = domainResources(input.resources);
    const webSources = trackWebSourceSelections(baseToolsetOptions.onWebSourceSelection);
    const toolsetOptions: ResearchToolsetOptions = {
      ...baseToolsetOptions,
      answerMedia: false,
      onWebSourceSelection: webSources.onSelection,
      maxResultChars,
      pageQuestion: delegatedPageQuestion(input.question ?? input.task),
      ...(allowedHosts.length > 0 ? { pageHosts: allowedHosts } : {}),
      ...(baseToolsetOptions.searchProvider
        ? {
            searchProvider: restrictSearchProvider(
              baseToolsetOptions.searchProvider.scoped?.() ?? baseToolsetOptions.searchProvider,
              allowedHosts,
            ),
          }
        : {}),
    };
    const created = this.deps.toolsetFactory(toolsetOptions);

    const emit = input.onEvent;
    const log = (event: SubAgentLogEvent): void => this.deps.logger?.logSubAgent(event);
    const startedAt = Date.now();
    const maxRounds = input.budget?.maxRounds ?? this.deps.maxRounds ?? DEFAULT_MAX_ROUNDS;
    const maxSearches = input.budget?.maxSearches ?? this.deps.maxSearches ?? DEFAULT_MAX_SEARCHES;

    log({
      type: "session-start",
      task: input.task,
      model: this.deps.model,
      maxRounds,
      maxResultChars,
      maxSearches,
      reasoning: this.deps.reasoning
        ? { enabled: this.deps.reasoning.enabled, effort: this.deps.reasoning.effort }
        : undefined,
    });

    emit?.({ type: SUB_AGENT_PHASE, message: "Planning…" });

    const messages: ChatMessage[] = buildThinkingResearchMessages({
      question: input.task,
      requiredTools: [],
      answersParent: true,
      toolContext: {
        availableTools: created.tools.definitions().map((definition) => definition.function.name),
        parallelToolCalls: SUB_AGENT_POLICY.parallelToolCalls,
        pageScope: created.tools.pageScope(INDEX_SEARCH_TOOL),
        pageToolSet: created.tools.pageToolSet(),
        ...(created.tools.pageContent() ? { pageContent: created.tools.pageContent() } : {}),
        ...(toolsetOptions.mcp
          ? {
              mcpSources: toolsetOptions.mcp.sources(),
              ...(toolsetOptions.mcpEvidence === true ? { mcpEvidence: true } : {}),
            }
          : {}),
      },
    });
    messages.splice(1, 0, {
      role: "system",
      content: buildSubAgentFraming({
        maxSearches,
        ...(input.resources ? { resources: input.resources } : {}),
        ...(toolsetOptions.mcp && !created.tools.has("search_web") ? { webSearchTool: false } : {}),
      }),
    });

    const modelRound =
      this.deps.scopeModelRound?.(this.deps.modelRound, input.sessionId) ?? this.deps.modelRound;
    let draftSnapshot: ResearchEvidenceSnapshot | undefined;
    const result = await new ThinkingResearchRunner({
      modelRound,
      model: this.deps.model,
      messages,
      tools: created.tools,
      policy: SUB_AGENT_POLICY,
      temperature: this.deps.temperature,
      maxTokens: this.deps.maxTokens,
      reasoning: this.deps.reasoning,
      signal: input.signal,
      maxRounds,
      finalAnswerRound: true,
      maxResultChars,
      maxSearchCalls: maxSearches,
      ...(input.reviewCitations && created.tools.has(created.tools.pageReading().open)
        ? {
            reviewAnswer: ({ answerText, roundsLeft }) => {
              if (roundsLeft < CITATION_REVIEW_MIN_ROUNDS_LEFT) return null;
              draftSnapshot = created.evidence.snapshot();
              return citationReviewMessage(answerText, draftSnapshot, created.tools.pageReading());
            },
          }
        : {}),
      onToolCall: (id, name, label, round, args) => {
        log({ type: "tool-call", round, name, label });
        emit?.({ type: SUB_AGENT_PHASE, message: phaseForTool(name) });
        emit?.({ type: SUB_AGENT_TOOL_START, data: { id, name, label, round } });
        input.onToolCall?.({ id, name, label, round, ...(args ? { args } : {}) });
      },
      onToolResult: (id, ok, resolvedLabel, resultSummary, resultJson) => {
        log({ type: "tool-result", name: resolvedLabel ?? "", ok, summary: resultSummary });
        emit?.({
          type: SUB_AGENT_TOOL_END,
          data: { id, ok, resolvedLabel, resultSummary },
        });
        input.onToolResult?.({ id, ok, resolvedLabel, resultSummary, resultJson });
      },
    }).run();

    const loopDurationMs = Date.now() - startedAt;
    const failureReason = result.ok ? undefined : result.reason;
    let answerText = result.ok ? result.answerText : "";
    log({
      type: "loop-complete",
      ok: result.ok,
      reason: failureReason,
      rounds: result.rounds,
      totalCalls: result.totalCalls,
      duplicateCalls: result.duplicateCalls,
      totalResultChars: result.totalResultChars,
      stopReasons: result.stopReasons,
      answerChars: answerText.length,
      usage: result.usage,
      durationMs: loopDurationMs,
    });

    const collected = created.evidence.snapshot();
    const restoredSnapshot = result.ok && result.restoredDraft ? draftSnapshot : undefined;
    const snapshot = restoredSnapshot ?? collected;
    const usedSynthesisFallback =
      !input.signal?.aborted && (!answerText.trim() || looksLikeLeakedToolCall(answerText));
    if (usedSynthesisFallback) {
      emit?.({ type: SUB_AGENT_PHASE, message: "Synthesizing evidence…" });
      answerText = await this.synthesizeFromEvidence(
        input,
        snapshot,
        created.tools.pageToolSet(),
        modelRound,
        log,
      );
    }
    answerText = expandShortWebCitations(
      answerText,
      snapshot.evidence.map(({ id }) => id),
    );

    const durationMs = usedSynthesisFallback ? Date.now() - startedAt : loopDurationMs;
    log({
      type: "session-complete",
      sourceCount: snapshot.evidence.length,
      usedSynthesisFallback,
      durationMs,
    });

    const searches = countSearchCalls(
      result.diagnostics,
      (name) => created.tools.pageScope(name) === "pages",
    );
    const telemetry: SubAgentTelemetry = {
      runId: newRunId(),
      durationMs,
      loopDurationMs,
      rounds: result.rounds,
      maxRounds,
      hitRoundLimit:
        failureReason === "model-round-limit-exceeded" ||
        (result.ok && result.finalRoundForced === true),
      ...(failureReason ? { failureReason } : {}),
      toolCalls: result.totalCalls,
      toolCounts: countToolCalls(result.diagnostics),
      duplicateToolCalls: result.duplicateCalls,
      searchCalls: searches.performed,
      maxSearches,
      searchBudgetRejections: searches.rejected,
      usedSynthesisFallback,
      answerChars: answerText.length,
      usage: result.usage,
      ...webSources.telemetry(),
    };

    const selected = selectRunEvidence(snapshot, answerText);
    return {
      answerText,
      snapshot: selected,
      telemetry,
      ...(selected.evidence.length < snapshot.evidence.length
        ? { unreadWebEvidence: summarizeUnreadWebEvidence(snapshot) }
        : {}),
      ...(restoredSnapshot ? { usageSnapshot: selectRunEvidence(collected, answerText) } : {}),
    };
  }

  private async synthesizeFromEvidence(
    input: SubAgentRunInput,
    snapshot: ResearchEvidenceSnapshot,
    pageToolSet: PageToolSet | undefined,
    modelRound: ModelRoundProvider,
    log: (event: SubAgentLogEvent) => void,
  ): Promise<string> {
    const logStart = (excerpts: string[]): string[] => {
      const excerptChars = excerpts.reduce(
        (total, excerpt) => total + excerpt.length - excerpt.indexOf("\n") - 1,
        0,
      );
      log({ type: "synthesis-start", sourceCount: excerpts.length, excerptChars });
      return excerpts;
    };
    if (forcedAnswerExcerpts(snapshot).length === 0) {
      logStart([]);
      log({ type: "synthesis-complete", outputChars: 0 });
      return "";
    }

    const answer = await synthesizeBoundedAnswer((evidenceChars) => {
      const excerpts = logStart(forcedAnswerExcerpts(snapshot, evidenceChars, pageToolSet));
      return {
        modelRound,
        model: this.deps.model,
        messages: [
          {
            role: "system",
            content:
              "The sub-agent's tool loop ended (out of budget or rounds) before writing a final " +
              "answer. Do NOT call any tool. Using only the evidence below, write the best possible " +
              "final answer to the task, citing sources with the same [url:...] / [evidenceId] format " +
              "already used in the tool results. Partial findings are far more useful than none.",
          },
          {
            role: "user",
            content: `Task: ${input.task}\n\nGathered evidence:\n${excerpts.join("\n\n")}`,
          },
        ],
        temperature: this.deps.temperature,
        maxTokens: this.deps.maxTokens,
        reasoning: this.deps.reasoning,
        signal: input.signal,
      };
    }).catch((error: unknown): ForcedAnswer => ({
      text: "",
      stopReason: "failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    log({
      type: "synthesis-complete",
      outputChars: answer.text.length,
      stopReason: answer.stopReason,
      error: answer.error,
    });
    return answer.text;
  }
}

/**
 * Splits the search tool calls of one loop into calls that ran and index searches the
 * runtime refused because the search budget was already spent; web searches beyond it still run.
 */
function countSearchCalls(
  diagnostics: readonly ToolCallDiagnostic[],
  searchesPagesOnly: (name: string) => boolean,
): {
  performed: number;
  rejected: number;
} {
  let performed = 0;
  let rejected = 0;
  for (const diagnostic of diagnostics) {
    if (!searchTool(diagnostic.name) || searchesPagesOnly(diagnostic.name)) continue;
    if (diagnostic.reason === SEARCH_BUDGET_REJECTION) rejected += 1;
    else performed += 1;
  }
  return { performed, rejected };
}

function countToolCalls(diagnostics: readonly ToolCallDiagnostic[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const diagnostic of diagnostics) {
    const name = CATALOGUE_TOOL_NAMES.has(diagnostic.name) ? diagnostic.name : OTHER_TOOLS;
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

function newRunId(): string {
  return `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const DOMAIN_RESOURCE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

function domainResources(resources: readonly string[] | undefined): string[] {
  return (resources ?? [])
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => DOMAIN_RESOURCE.test(entry));
}

function restrictSearchProvider(
  provider: SearchProvider,
  allowedHosts: readonly string[],
): SearchProvider {
  if (allowedHosts.length === 0) return provider;
  return {
    search: async (query, options) =>
      onAllowedHosts(await provider.search(query, { ...options, allowedHosts }), allowedHosts),
    ...(provider.searchBatch
      ? {
          searchBatch: async (queries, options) =>
            (await provider.searchBatch!(queries, { ...options, allowedHosts })).map((outcome) => ({
              ...outcome,
              results: onAllowedHosts(outcome.results, allowedHosts),
            })),
        }
      : {}),
    ...(provider.scoped
      ? { scoped: () => restrictSearchProvider(provider.scoped!(), allowedHosts) }
      : {}),
    ...(provider.requestTotals ? { requestTotals: () => provider.requestTotals!() } : {}),
    ...(provider.fetchPage
      ? {
          fetchPage: async (url, options) => {
            if (!hostAllowed(url, allowedHosts)) return restrictedPageFailure();
            const result = await provider.fetchPage!(url, options);
            return result.ok && !hostAllowed(result.finalUrl, allowedHosts)
              ? restrictedPageFailure()
              : result;
          },
        }
      : {}),
    ...(provider.fetchMetadata
      ? {
          fetchMetadata: async (url, options) => {
            if (!hostAllowed(url, allowedHosts)) return restrictedPageFailure();
            const result = await provider.fetchMetadata!(url, options);
            return result.ok && !hostAllowed(result.finalUrl, allowedHosts)
              ? restrictedPageFailure()
              : result;
          },
        }
      : {}),
    ...(provider.fetchDocument
      ? {
          fetchDocument: async (url, options) => {
            if (!hostAllowed(url, allowedHosts)) return restrictedPageFailure();
            const result = await provider.fetchDocument!(url, options);
            return result.ok && !hostAllowed(result.finalUrl, allowedHosts)
              ? restrictedPageFailure()
              : result;
          },
        }
      : {}),
    ...(provider.searchSourceLabels
      ? { searchSourceLabels: (query, options) => provider.searchSourceLabels!(query, options) }
      : {}),
  };
}

function onAllowedHosts(
  results: readonly SearchProviderResult[],
  allowedHosts: readonly string[],
): SearchProviderResult[] {
  return results.filter((result) => hostAllowed(result.source.url, allowedHosts));
}

function restrictedPageFailure() {
  return {
    ok: false as const,
    error: {
      code: "web-fetch-resource-restricted",
      message: "Page is outside the sub-agent resource allow-list.",
      retryable: false,
    },
  };
}

function phaseForTool(name: string): string {
  switch (name) {
    case "search_web":
      return "Searching the web…";
    case WEB_FETCH_TOOL:
    case WEB_LOAD_TOOL:
      return "Reading sources…";
    case "search_index":
      return "Searching the index…";
    case "read_note":
    case "get_active_note":
      return "Reading notes…";
    default:
      return "Working…";
  }
}
