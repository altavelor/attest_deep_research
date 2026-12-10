import type { ResearchAnswer } from "@core/answer";
import type { ResearchModeWebParameters } from "@core/research";
import {
  boundFindingText,
  intersectScope,
  separateClaimLines,
  type BranchAllocation,
  type BranchFinding,
  type BranchUsage,
  type ResearchBranch,
  type ResearchSourceScope,
  type ResearchWork,
} from "@core/research/deepResearch";
import type { ResearchStreamEvent } from "@application/contracts/research";
import type { ChatPageCaches } from "@application/ports/pageCache";
import type { McpTurnToolset } from "@application/ports";
import type { SubAgentPort } from "@application/research/subAgentPort";
import {
  citationIdsFromText,
  normalizeCitationTokens,
  removeUnknownCitationTokens,
  webUrlEvidenceIndex,
} from "../strategies/citations";
import {
  BranchNoFindingsError,
  BranchUnavailableError,
  RESEARCH_BRANCH_MAX_RESULT_CHARS,
  claimsField,
  findingCitationTokens,
  openedDocuments,
  unreadWebFinding,
  withPriorCitations,
  type BranchRunner,
  countCitedUnreadWebPages,
} from "./branchRunner";
import { subAgentToolContext, type SubAgentToolSources } from "../sub-agent/subAgentToolContext";

export interface MainBranchRunnerDeps {
  engine: SubAgentPort;
  sources: SubAgentToolSources;
  web: ResearchModeWebParameters;
  pageCaches?: ChatPageCaches;
  chatScope: ResearchSourceScope | null;
  branches: readonly ResearchBranch[];
  mcp?: McpTurnToolset;
  registerAnswer?(answer: ResearchAnswer): ResearchAnswer;
  onEvent?(event: ResearchStreamEvent): void;
  now(): Date;
}

/**
 * Runs a branch in the parent run with the Thinking engine: the branch task is the question of a
 * fresh model context, tools follow the branch scope intersected with the chat's scope without
 * sub-agents or note mutation, and the allocation bounds rounds and searches. Pages it fetches are
 * kept in a cache of that attempt only, released when it ends. Evidence enters the conversation
 * registry through the answer registration of the chat turn; MCP tools of the turn, when given,
 * are offered but their results never become evidence.
 */
export class MainBranchRunner implements BranchRunner {
  readonly path = "main" as const;
  private readonly usages = new Map<string, BranchUsage>();

  constructor(private readonly deps: MainBranchRunnerDeps) {}

  async run(
    work: ResearchWork,
    allocation: BranchAllocation,
    signal: AbortSignal,
  ): Promise<BranchFinding> {
    const branch = this.deps.branches.find((entry) => entry.branchId === work.branchId);
    const chatScope = this.deps.chatScope;
    const scope = branch && chatScope ? intersectScope(branch.sourceScope, chatScope) : null;
    if (!scope)
      throw new BranchUnavailableError("The branch has no source available in this chat.");
    this.usages.delete(work.workId);
    const emit = this.deps.onEvent;
    const pageCache = this.deps.pageCaches?.openRun();
    const toolContext = subAgentToolContext(
      this.deps.sources,
      {
        searchMode: scope,
        contextPaths: [],
        indexScope: scope === "webOnly" ? "none" : "all-allowed",
        allowActiveFile: false,
        allowNoteMutation: false,
      },
      this.deps.web,
    );
    const result = await this.deps.engine
      .run({
        task: work.task,
        toolContext: {
          ...toolContext,
          ...(pageCache ? { pageCache } : {}),
          ...(this.deps.mcp ? { mcp: this.deps.mcp } : {}),
        },
        budget: {
          maxRounds: allocation.modelRounds,
          maxSearches: allocation.searches,
          ...(pageCache ? { maxResultChars: RESEARCH_BRANCH_MAX_RESULT_CHARS } : {}),
        },
        signal,
        onToolCall: (call) =>
          emit?.({
            type: "tool-call-start",
            ...call,
            id: `${work.workId}:${call.id}`,
            label: this.deps.mcp?.labelOf(call.name, call.args) ?? call.label,
          }),
        onToolResult: (outcome) =>
          emit?.({ type: "tool-call-end", ...outcome, id: `${work.workId}:${outcome.id}` }),
      })
      .finally(() => pageCache?.close());
    const evidence = [...result.snapshot.evidence];
    const telemetry = result.telemetry;
    const opened = openedDocuments(result.snapshot);
    this.usages.set(work.workId, {
      modelRounds: telemetry?.rounds ?? allocation.modelRounds,
      searches: telemetry?.searchCalls ?? allocation.searches,
      evidenceItems: opened,
      fetches: opened,
      sources: result.snapshot.evidence.length,
      ...(telemetry?.toolCounts ? { toolCounts: telemetry.toolCounts } : {}),
      ...(telemetry
        ? { inputTokens: telemetry.usage.inputTokens, outputTokens: telemetry.usage.outputTokens }
        : {}),
    });
    if (signal.aborted) throw new DOMException("Branch stopped", "AbortError");
    const normalized = normalizeCitationTokens(result.answerText, webUrlEvidenceIndex(evidence), {
      allowUnregisteredWebReferences: false,
    });
    const text = removeUnknownCitationTokens(
      normalized.text,
      new Set(evidence.map((chunk) => chunk.id)),
    ).trim();
    if (text === "") throw new BranchNoFindingsError();
    const answer: ResearchAnswer = {
      question: work.task,
      answer: separateClaimLines(text),
      citations: [...result.snapshot.citations],
      evidence,
      followUpQuestions: [],
      createdAt: this.deps.now().toISOString(),
    };
    const registered = this.deps.registerAnswer?.(answer) ?? answer;
    const mapped = withPriorCitations(work, registered.answer);
    if (mapped.text === "") throw new BranchNoFindingsError();
    const bounded = boundFindingText(mapped.text);
    const cited = citationIdsFromText(bounded.text);
    const citedChunks = (registered.evidence ?? []).filter((chunk) => cited.has(chunk.id));
    const citedUrls = webUrlEvidenceIndex(citedChunks);
    const citedSnapshotIds = new Set(
      evidence.flatMap(({ id, source }) =>
        source.kind === "web" && citedUrls.has(source.url) ? [id] : [],
      ),
    );
    return {
      ...bounded,
      citationTokens: findingCitationTokens(
        citedChunks.map((chunk) => chunk.id),
        mapped.tokens,
        cited,
      ),
      partial: telemetry?.failureReason !== undefined,
      citedUnreadSources: countCitedUnreadWebPages(result.snapshot, citedChunks),
      ...unreadWebFinding(result.snapshot, citedSnapshotIds, result.unreadWebEvidence),
      ...claimsField(
        work,
        mapped.text,
        (registered.evidence ?? []).map((chunk) => ({ token: chunk.id, text: chunk.text })),
      ),
    };
  }

  usage(workId: string): BranchUsage | null {
    return this.usages.get(workId) ?? null;
  }
}
