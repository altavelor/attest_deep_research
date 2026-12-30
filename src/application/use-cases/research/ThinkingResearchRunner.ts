import {
  ChatMessage,
  ChatRequest,
  ModelRoundDelta,
  ModelRoundProvider,
  ModelToolOutput,
  ProviderContinuationState,
} from "@core/agent";
import type { ModelRoundRequest } from "@core/agent";
import { ToolEvent } from "@core/agent";
import {
  ContextAgingDiagnostics,
  ReasoningSegmentAttribution,
  RoundPromptDeltaDiagnostic,
  ToolCallDiagnostic,
} from "@core/diagnostics";
import {
  ResearchExecutionPolicy,
  roundStage,
  WRAP_UP_ROUNDS_LEFT,
  wrapUpNotice,
} from "@core/research";
import { ToolManager } from "@application/tools/ToolManager";
import { buildRoundPromptDelta } from "./thinkingPromptLog";
import { collectThinkingModelRound } from "./ThinkingModelRoundCollector";
import { ThinkingToolRoundExecutor } from "./ThinkingToolRoundExecutor";
import { ThinkingContextAging } from "./ThinkingContextAging";
import type { ThinkingRoundHooks } from "./subAgentRoundHooks";
import { unusableAnswerText } from "./forcedAnswerSynthesis";
import { canRetryCutRound, cutRoundMessage } from "./thinkingCutRound";
import { ThinkingAnswerReview, type AnswerReviewer } from "./thinkingAnswerReview";
import { reportedTokenCount } from "./reportedTokenCount";

export type ThinkingFallbackReason =
  | "multiple-mandatory-tools-unresolved"
  | "mandatory-repair-failed"
  | "model-round-limit-exceeded"
  | "tool-result-budget-exceeded"
  | "provider-error"
  | "cancelled"
  | "context-limit-exceeded"
  | "loop-detected";

export interface ThinkingResearchRunnerOptions {
  modelRound: ModelRoundProvider;
  model: string;
  messages: ChatMessage[];
  tools: ToolManager;
  policy: ResearchExecutionPolicy;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  maxRounds?: number;
  finalAnswerRound?: boolean;
  maxResultChars?: number;

  maxParallelSubAgents?: number;

  maxParallelToolCalls?: number;

  maxSearchCalls?: number;
  reasoning?: ModelRoundRequest["reasoning"];
  onDelta?: (delta: ModelRoundDelta, round: number) => void;
  onAnswerReset?: () => void;
  onRoundClassified?: (round: number, classification: "intermediate" | "final") => void;
  onRoundStart?: (round: number, limit: number) => void;
  onRoundEnd?: (
    round: number,
    limit: number,
    usage: { inputTokens: number; outputTokens: number },
  ) => void;
  onToolCall?: (
    id: string,
    name: string,
    label: string,
    round: number,
    args?: Record<string, unknown>,
  ) => void;
  onToolResult?: (
    id: string,
    ok: boolean,
    resolvedLabel?: string,
    resultSummary?: string,
    resultJson?: string,
  ) => void;

  onToolEvent?: (callId: string, event: ToolEvent) => void;

  roundHooks?: ThinkingRoundHooks;

  imageDelivery?: { take(): ChatMessage | undefined };

  reviewAnswer?: AnswerReviewer;

  endingTool?: string;
}

export type ThinkingResearchResult = ThinkingResearchSuccess | ThinkingResearchFailure;

export interface ThinkingResearchSuccess {
  ok: true;
  answerText: string;
  finalRoundForced?: boolean;
  endedByTool?: true;
  finalAnswerSource?: "clean-synthesis";
  answerCut?: true;
  restoredDraft?: true;
  diagnostics: ToolCallDiagnostic[];
  satisfiedTools: string[];
  repairedTools: string[];
  rounds: number;
  totalCalls: number;
  duplicateCalls: number;
  phases: string[];
  promptRounds: RoundPromptDeltaDiagnostic[];
  stopReasons: string[];
  maxResultChars: number;
  totalResultChars: number;
  reasoningItemCount: number;
  reasoningSegments: ReasoningSegmentAttribution[];
  continuationRounds: number;
  deliveredResults: string[];
  contextAging?: ContextAgingDiagnostics;
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedInputTokens: number;
  };
}

export interface ThinkingResearchFailure {
  ok: false;
  reason: ThinkingFallbackReason;
  diagnostics: ToolCallDiagnostic[];
  satisfiedTools: string[];
  repairedTools: string[];
  rounds: number;
  totalCalls: number;
  duplicateCalls: number;
  phases: string[];
  promptRounds: RoundPromptDeltaDiagnostic[];
  stopReasons: string[];
  maxResultChars: number;
  totalResultChars: number;
  reasoningItemCount: number;
  reasoningSegments: ReasoningSegmentAttribution[];
  continuationRounds: number;
  deliveredResults: string[];
  contextAging?: ContextAgingDiagnostics;
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedInputTokens: number;
  };
}

const DEFAULT_MAX_ROUNDS = 30;

export const DEFAULT_MAX_RESULT_CHARS = 80_000;

const DEFAULT_MAX_PARALLEL_SUB_AGENTS = 3;

const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 5;

const SYNTHESIS_NUDGE =
  "Stop calling tools and write the final answer now from the evidence already gathered, " +
  "citing sources as instructed. If part of the question stays open, say what is not known " +
  "about the subject rather than omitting it.";

export class ThinkingResearchRunner {
  constructor(private readonly options: ThinkingResearchRunnerOptions) {}

  /** Asks the delegated-work barrier whether the final draft may be published. */
  private async finalizeDecision(): Promise<"ready" | "resume-with-results"> {
    const hooks = this.options.roundHooks;
    return hooks ? hooks.beforeFinalize(this.options.signal) : "ready";
  }

  /** Tells whether a successful call of the turn-ending tool happened in this round. */
  private endedByTool(executor: ThinkingToolRoundExecutor, round: number): boolean {
    const name = this.options.endingTool;
    return (
      name !== undefined &&
      executor.diagnostics.some(
        (call) => call.round === round && call.name === name && call.status === "success",
      )
    );
  }

  async run(): Promise<ThinkingResearchResult> {
    const answerReview = new ThinkingAnswerReview(this.options.reviewAnswer);
    const result = await this.runRounds(answerReview);
    return answerReview.settle(result, this.options.signal?.aborted === true);
  }

  private async runRounds(answerReview: ThinkingAnswerReview): Promise<ThinkingResearchResult> {
    const messages = this.options.messages.map((message) => ({ ...message }));
    const required = new Set(this.options.policy.requiredTools);
    const satisfied = new Set<string>();
    const repaired = new Set<string>();
    const maxRounds = this.options.maxRounds ?? DEFAULT_MAX_ROUNDS;
    const maxResultChars = this.options.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS;
    const toolExecutor = new ThinkingToolRoundExecutor({
      tools: this.options.tools,
      signal: this.options.signal,
      maxResultChars,
      maxParallelSubAgents: this.options.maxParallelSubAgents ?? DEFAULT_MAX_PARALLEL_SUB_AGENTS,
      maxParallelToolCalls: this.options.maxParallelToolCalls ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS,
      ...(this.options.maxSearchCalls !== undefined
        ? { maxSearchCalls: this.options.maxSearchCalls }
        : {}),
      onToolCall: this.options.onToolCall,
      onToolResult: this.options.onToolResult,
      onToolEvent: this.options.onToolEvent,
    });
    let phase: "bootstrap" | "repair" | "research" = "bootstrap";
    let repairTool: string | undefined;
    let forceSynthesis = false;
    let synthesisRequested = false;
    let continuationNudgeDelivered = false;
    let consecutiveNoProgressRounds = 0;
    let rounds = 0;
    let cutRound: number | undefined;
    let roundLimit = maxRounds;
    const phases: string[] = [];
    const promptRounds: RoundPromptDeltaDiagnostic[] = [];
    const serviceMessages = new Set<ChatMessage>();
    let promptLoggedCount = 0;
    const stopReasons: string[] = [];
    let continuation: ProviderContinuationState | undefined;
    let toolOutputs: ModelToolOutput[] | undefined;
    let reasoningItemCount = 0;
    const reasoningSegments: ReasoningSegmentAttribution[] = [];
    let continuationRounds = 0;
    const deliveredResults: string[] = [];
    const contextAging = new ThinkingContextAging(this.options.tools.pageReading());
    const usage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 };

    const failure = (reason: ThinkingFallbackReason): ThinkingResearchFailure => ({
      ok: false,
      reason,
      diagnostics: toolExecutor.diagnostics,
      satisfiedTools: [...satisfied],
      repairedTools: [...repaired],
      rounds,
      totalCalls: toolExecutor.totalCalls,
      duplicateCalls: toolExecutor.duplicateCalls,
      phases,
      promptRounds,
      stopReasons,
      maxResultChars,
      totalResultChars: toolExecutor.totalResultChars,
      reasoningItemCount,
      reasoningSegments,
      continuationRounds,
      deliveredResults,
      ...(contextAging.summary ? { contextAging: contextAging.summary } : {}),
      usage,
    });

    const success = (answerText: string, finalRoundForced = false): ThinkingResearchSuccess => {
      const { ok: _ok, reason: _reason, ...stats } = failure("cancelled");
      return { ...stats, ok: true, answerText, ...(finalRoundForced ? { finalRoundForced } : {}) };
    };

    const endedRun = (): ThinkingResearchSuccess => ({ ...success(""), endedByTool: true });

    try {
      for (let round = 1; round <= roundLimit; round += 1) {
        rounds = round;
        const roundPhase = phase;
        phases.push(phase);
        if (this.options.signal?.aborted) return failure("cancelled");
        this.options.onRoundStart?.(round, roundLimit);
        const stage = this.options.finalAnswerRound
          ? roundStage(round - (roundLimit - maxRounds), maxRounds)
          : "work";
        const finalRoundForced =
          stage === "answer" && missingTools(required, satisfied).length === 0;
        if (finalRoundForced) forceSynthesis = true;

        const toolChoice: ChatRequest["toolChoice"] = forceSynthesis
          ? { type: "none" }
          : phase === "bootstrap"
            ? this.options.policy.bootstrapChoice
            : phase === "repair"
              ? this.options.policy.supportsSpecificChoice
                ? { type: "specific", name: repairTool! }
                : { type: "required" }
              : { type: "auto" };
        const delivery = await this.options.roundHooks?.beforeModelRound();
        const roundMessages: ChatMessage[] = [];
        if (delivery) {
          deliveredResults.push(delivery);
          const deliveryMessage: ChatMessage = { role: "user", content: delivery };
          serviceMessages.add(deliveryMessage);
          roundMessages.push(deliveryMessage);
        }
        const pictures = this.options.imageDelivery?.take();
        if (pictures) {
          serviceMessages.add(pictures);
          roundMessages.push(pictures);
        }
        if (stage === "wrap-up" && !forceSynthesis) {
          const notice: ChatMessage = { role: "user", content: wrapUpNotice(WRAP_UP_ROUNDS_LEFT) };
          serviceMessages.add(notice);
          roundMessages.push(notice);
        }
        for (const message of answerReview.takeMessages()) {
          serviceMessages.add(message);
          roundMessages.push(message);
        }
        if (
          continuation
            ? forceSynthesis && !continuationNudgeDelivered
            : finalRoundForced && !synthesisRequested
        ) {
          roundMessages.push({ role: "user", content: SYNTHESIS_NUDGE });
          if (continuation) continuationNudgeDelivered = true;
        }
        if (toolChoice?.type === "none") contextAging.restoreAndFreeze(messages);
        if (!continuation) {
          messages.push(...roundMessages);
          contextAging.apply(messages, round);
        }
        promptRounds.push(
          buildRoundPromptDelta(
            round,
            toolChoice,
            continuation
              ? [...messages.slice(promptLoggedCount), ...roundMessages]
              : messages.slice(promptLoggedCount),
            toolOutputs,
            serviceMessages,
          ),
        );
        promptLoggedCount = messages.length;
        const continuedRequest = continuation !== undefined;
        const response = await collectThinkingModelRound(
          this.options,
          this.options.modelRound,
          messages,
          toolChoice,
          continuation,
          toolOutputs,
          round,
          undefined,
          continuation ? roundMessages : undefined,
        );
        continuation = response.continuation;
        reasoningItemCount += response.reasoningItemCount;
        for (const segment of response.reasoningSegments) {
          reasoningSegments.push({
            segmentId: segment.segmentId,
            round,
            phase: roundPhase,
            chars: segment.chars,
          });
        }
        if (continuation) continuationRounds += 1;
        usage.inputTokens += response.usage.inputTokens;
        usage.outputTokens += response.usage.outputTokens;
        usage.reasoningTokens += response.usage.reasoningTokens;
        usage.cachedInputTokens += response.usage.cachedInputTokens;
        this.options.onRoundEnd?.(round, roundLimit, {
          inputTokens: reportedTokenCount(response.usage.inputTokens) ?? 0,
          outputTokens: reportedTokenCount(response.usage.outputTokens) ?? 0,
        });
        toolOutputs = undefined;
        stopReasons.push(response.stopReason);
        if (response.stopReason === "error") return failure("provider-error");
        if (response.stopReason === "length") {
          const retry = canRetryCutRound({
            alreadyRetried: cutRound !== undefined,
            continuedRequest,
            missingRequiredTools: missingTools(required, satisfied).length,
          });
          if (!retry) return failure("context-limit-exceeded");
          cutRound = round;
          roundLimit += 1;
          forceSynthesis = true;
          synthesisRequested = true;
          continuation?.dispose();
          continuation = undefined;
          this.options.roundHooks?.afterRoundAccepted();
          this.options.onRoundClassified?.(round, "intermediate");
          messages.push(cutRoundMessage());
          continue;
        }
        this.options.roundHooks?.afterRoundAccepted();

        if (response.toolCalls.length === 0) {
          const missing = missingTools(required, satisfied);
          if (
            missing.length === 0 &&
            phase !== "repair" &&
            ((await this.finalizeDecision()) === "resume-with-results" ||
              answerReview.request({
                answerText: response.content,
                forceSynthesis,
                roundsLeft: roundLimit - round,
                historyKept: continuation !== undefined || continuationRounds === 0,
              }))
          ) {
            this.options.onRoundClassified?.(round, "intermediate");
            if (!continuation) messages.push({ role: "assistant", content: response.content });
            continue;
          }
          if (missing.length === 0 && phase !== "repair") {
            const retried = cutRound === round - 1;
            const unusable = unusableAnswerText(response.content);
            this.options.onRoundClassified?.(round, unusable ? "intermediate" : "final");
            if (unusable && retried) return failure("context-limit-exceeded");
            return success(response.content, finalRoundForced);
          }
          if (phase === "bootstrap" && missing.length === 1) {
            this.options.onRoundClassified?.(round, "intermediate");
            phase = "repair";
            repairTool = missing[0];
            continue;
          }
          return failure(
            missing.length > 1 ? "multiple-mandatory-tools-unresolved" : "mandatory-repair-failed",
          );
        }

        if (response.streamedText) {
          this.options.onRoundClassified?.(round, "intermediate");
        }

        if (!continuation) {
          messages.push({
            role: "assistant",
            content: response.content,
            toolCalls: response.toolCalls,
          });
        }

        contextAging.record(response.toolCalls, round);
        const roundOptions = {
          round,
          phase,
          repairTool,
          requiredTools: required,
          satisfiedTools: satisfied,
          continuation: Boolean(continuation),
          forceSynthesis,
        };
        const endingRounds = [];
        for (const call of response.toolCalls) {
          if (call.name !== this.options.endingTool) continue;
          endingRounds.push(await toolExecutor.execute({ ...roundOptions, calls: [call] }));
          if (this.endedByTool(toolExecutor, round)) return endedRun();
        }
        const otherCalls = response.toolCalls.filter(
          (call) => call.name !== this.options.endingTool,
        );
        const executed =
          otherCalls.length > 0 || endingRounds.length === 0
            ? [...endingRounds, await toolExecutor.execute({ ...roundOptions, calls: otherCalls })]
            : endingRounds;
        const toolRound = {
          toolMessages: executed.flatMap((item) => item.toolMessages),
          toolOutputs: executed.flatMap((item) => item.toolOutputs),
          noProgress: executed.every((item) => item.noProgress),
        };
        if (continuation) {
          toolOutputs = toolRound.toolOutputs;
        } else {
          messages.push(...toolRound.toolMessages);
        }
        if (this.endedByTool(toolExecutor, round)) return endedRun();

        if (toolRound.noProgress) {
          consecutiveNoProgressRounds += 1;
        } else {
          consecutiveNoProgressRounds = 0;
        }

        if (toolExecutor.isBudgetExhausted || consecutiveNoProgressRounds >= 2) {
          if (missingTools(required, satisfied).length > 0) {
            return failure(
              toolExecutor.isBudgetExhausted ? "tool-result-budget-exceeded" : "loop-detected",
            );
          }
          if (this.options.finalAnswerRound === true && phase === "repair") {
            repaired.add(repairTool!);
            phase = "research";
          }
          forceSynthesis = true;
          if (!synthesisRequested) {
            synthesisRequested = true;
            this.options.onRoundClassified?.(round, "intermediate");
            if (!continuation) {
              messages.push({
                role: "user",
                content: SYNTHESIS_NUDGE,
              });
            }
          }
          continue;
        }

        const missing = missingTools(required, satisfied);
        if (phase === "bootstrap") {
          if (missing.length === 0) {
            phase = "research";
          } else if (missing.length === 1) {
            if (toolExecutor.mandatoryFailure(missing[0]) === false) {
              return failure("mandatory-repair-failed");
            }
            phase = "repair";
            repairTool = missing[0];
          } else {
            return failure("multiple-mandatory-tools-unresolved");
          }
        } else if (phase === "repair") {
          if (missing.length > 0) return failure("mandatory-repair-failed");
          repaired.add(repairTool!);
          phase = "research";
        }
      }
      return failure("model-round-limit-exceeded");
    } catch (error) {
      return failure(
        this.options.signal?.aborted || isAbortError(error) ? "cancelled" : "provider-error",
      );
    } finally {
      continuation?.dispose();
    }
  }
}

function missingTools(required: Set<string>, satisfied: Set<string>): string[] {
  return [...required].filter((name) => !satisfied.has(name));
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
