import type { RunMetrics } from "@application/contracts/research";
import type {
  ChatModelProvider,
  ChatRequest,
  ChatResponseChunk,
  ModelRoundProvider,
  ModelRoundRequest,
  ModelRoundResult,
} from "@core/agent";
import { MAX_STAGE_ENTRIES } from "@core/diagnosticsRun";
import { estimateChatMessagesTokens, estimateTextTokens } from "@core/research";
import { reportedTokenCount } from "./reportedTokenCount";
import { streamedChunkChars } from "./streamedChunkChars";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export type RequestRole = "answer" | "extraction";

export interface StageTokenUsage extends TokenUsage {
  stage: string;
  requests: number;
  limitedRequests: number;
  extractionRequests?: number;
  limitedExtractionRequests?: number;
  startedAt: string;
  endedAt: string;
}

interface StageRecord {
  startedAt: Date;
  endedAt: Date;
  requests: number;
  limitedRequests: number;
  extractionRequests: number;
  limitedExtractionRequests: number;
}

const FIRST_STAGE = "gathering";
const MAIN_SESSION = "main";

/**
 * Counts the input and output tokens the model providers of one answer report, in total and per
 * stage of the answer, with the requests each stage made and the times it ran. Wrapped providers add
 * the usage their streams or rounds report and count every call as one request; counts that are not
 * non-negative safe integers are ignored.
 */
export class TokenUsageMeter {
  private usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  private reported = false;
  private cachedInputTokens = 0;
  private streamedOutputChars = 0;
  private streamedOutputCharsBySession: Record<string, number> = {};
  private nextSessionId = 0;
  private listener: ((metrics: RunMetrics) => void) | undefined;
  private requests = 0;
  private limitedRequests = 0;
  private stage = FIRST_STAGE;
  private stages = new Map<string, TokenUsage>();
  private records = new Map<string, StageRecord>();
  private contextEnabled = false;
  private contextVersion = 0;
  private mainContextTokens: number | undefined;
  private contextSession: string | undefined;

  constructor(private readonly now: () => Date = () => new Date()) {
    this.reset();
  }

  reset(): void {
    this.contextVersion += 1;
    this.contextEnabled = false;
    this.mainContextTokens = undefined;
    this.contextSession = undefined;
    this.usage = { inputTokens: 0, outputTokens: 0 };
    this.reported = false;
    this.cachedInputTokens = 0;
    this.streamedOutputChars = 0;
    this.streamedOutputCharsBySession = {};
    this.requests = 0;
    this.limitedRequests = 0;
    this.stage = FIRST_STAGE;
    this.stages = new Map();
    this.records = new Map([[FIRST_STAGE, newRecord(this.now())]]);
  }

  trackMainContext(enabled: boolean): void {
    this.contextEnabled = enabled;
  }

  /** Charges later usage and requests to the named stage and closes the stage being left. */
  enter(stage: string): void {
    const at = this.now();
    this.records.get(this.stage)!.endedAt = at;
    if (!this.records.has(stage)) this.records.set(stage, newRecord(at));
    this.stage = stage;
  }

  /**
   * Counts one model call in the current stage and in the run, whether or not it reported usage. A
   * call of the extraction role is also counted apart from the answer calls.
   */
  noteRequest(limited: boolean, role: RequestRole = "answer"): void {
    const record = this.records.get(this.stage)!;
    record.requests += 1;
    this.requests += 1;
    if (role === "extraction") record.extractionRequests += 1;
    if (limited) {
      record.limitedRequests += 1;
      this.limitedRequests += 1;
      if (role === "extraction") record.limitedExtractionRequests += 1;
    }
    this.notify();
  }

  add(
    usage:
      | { inputTokens?: unknown; outputTokens?: unknown; cachedInputTokens?: unknown }
      | null
      | undefined,
  ): void {
    if (!usage) return;
    const input = reportedTokenCount(usage.inputTokens);
    const output = reportedTokenCount(usage.outputTokens);
    if (input === null && output === null) return;
    this.reported = true;
    this.usage = sum(this.usage, input, output);
    this.cachedInputTokens += Math.min(
      reportedTokenCount(usage.cachedInputTokens) ?? 0,
      input ?? 0,
    );
    const stage = this.stages.get(this.stage) ?? { inputTokens: 0, outputTokens: 0 };
    this.stages.set(this.stage, sum(stage, input, output));
    if (input || output) this.notify();
  }

  observe(listener: ((metrics: RunMetrics) => void) | undefined): void {
    this.listener = listener;
  }

  metrics(): RunMetrics {
    const limit = Number.MAX_SAFE_INTEGER;
    return {
      inputTokens: Math.min(this.usage.inputTokens, limit),
      outputTokens: Math.min(this.usage.outputTokens, limit),
      cachedInputTokens: Math.min(this.cachedInputTokens, limit),
      requests: Math.min(this.requests, limit),
      ...(this.mainContextTokens === undefined
        ? {}
        : { mainContextTokens: this.mainContextTokens }),
      ...(this.streamedOutputChars
        ? {
            streamedOutputChars: this.streamedOutputChars,
            streamedOutputCharsBySession: { ...this.streamedOutputCharsBySession },
          }
        : {}),
    };
  }

  private notify(): void {
    try {
      this.listener?.(this.metrics());
    } catch {
      return;
    }
  }

  /**
   * Returns the counted usage, requests and times of each stage that reported usage, in the order
   * the stages first reported, at most twelve; the current stage ends now.
   */
  byStage(): StageTokenUsage[] {
    const closedAt = this.now();
    return [...this.stages].slice(0, MAX_STAGE_ENTRIES).map(([stage, usage]) => {
      const record = this.records.get(stage)!;
      return {
        stage,
        ...usage,
        requests: record.requests,
        limitedRequests: record.limitedRequests,
        ...(record.extractionRequests > 0
          ? {
              extractionRequests: record.extractionRequests,
              limitedExtractionRequests: record.limitedExtractionRequests,
            }
          : {}),
        startedAt: record.startedAt.toISOString(),
        endedAt: (stage === this.stage ? closedAt : record.endedAt).toISOString(),
      };
    });
  }

  /** Returns the counted usage, or null when no provider reported any. */
  total(): TokenUsage | null {
    return this.reported ? { ...this.usage } : null;
  }

  /** Returns the model calls of the run and how many of them stopped at the output limit. */
  requestTotals(): { requests: number; limitedRequests: number } {
    return { requests: this.requests, limitedRequests: this.limitedRequests };
  }

  /** Wraps a chat model so its calls are counted under the given role, the answer role by default. */
  chatModel(provider: ChatModelProvider, role: RequestRole = "answer"): ChatModelProvider {
    const add = this.add.bind(this);
    const noteOutput = this.noteOutput.bind(this);
    const beginContext = this.beginContext.bind(this);
    const addContextOutput = this.addContextOutput.bind(this);
    const finishContext = this.finishContext.bind(this);
    const noteRequest = (limited: boolean): void => this.noteRequest(limited, role);
    return {
      listModels: () => provider.listModels(),
      async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
        const context = role === "answer" ? beginContext(request, MAIN_SESSION) : undefined;
        let limited = false;
        try {
          for await (const chunk of provider.streamChat(request)) {
            if (role === "answer") {
              const chars = streamedChunkChars(chunk);
              addContextOutput(context, chars);
              noteOutput(MAIN_SESSION, chars);
            }
            for (const event of chunk.events ?? []) {
              if (event.type === "usage") {
                finishContext(context, event);
                add(event);
              }
              if (event.type === "complete" && event.stopReason === "length") limited = true;
            }
            yield chunk;
          }
        } finally {
          noteRequest(limited);
        }
      },
    };
  }

  /** Meters named child sessions across runs and assigns each unnamed research branch its own series. */
  agentRoundProvider(provider: ModelRoundProvider, id?: string): ModelRoundProvider {
    const sessionId = id === undefined ? `branch:${++this.nextSessionId}` : `agent:${id}`;
    return this.roundProvider(provider, sessionId);
  }

  roundProvider(provider: ModelRoundProvider, sessionId = MAIN_SESSION): ModelRoundProvider {
    return {
      listModels: () => provider.listModels(),
      runRound: async (request: ModelRoundRequest): Promise<ModelRoundResult> => {
        const context = this.beginContext(request, sessionId);
        let limited = false;
        try {
          const result = await provider.runRound({
            ...request,
            onDelta: (delta) => {
              if (!delta.terminal) {
                this.addContextOutput(context, delta.text.length);
                this.noteOutput(sessionId, delta.text.length);
              }
              request.onDelta?.(delta);
            },
          });
          this.finishContext(context, result.usage);
          this.add(result.usage);
          limited = result.stopReason === "length";
          return result;
        } finally {
          this.noteRequest(limited);
        }
      },
    };
  }

  private beginContext(request: ModelRoundRequest, sessionId: string): ContextRun | undefined {
    if (!this.contextEnabled || sessionId.startsWith("agent:")) return undefined;
    const messages = estimateChatMessagesTokens(request.messages);
    const tools = request.tools ? estimateTextTokens(JSON.stringify(request.tools)) : 0;
    const calls = request.messages.reduce(
      (total, message) =>
        total + (message.toolCalls ? estimateTextTokens(JSON.stringify(message.toolCalls)) : 0),
      0,
    );
    const extra =
      (request.toolOutputs ?? []).reduce(
        (total, item) => total + estimateTextTokens(item.output),
        0,
      ) +
      (request.continuationMessages ? estimateChatMessagesTokens(request.continuationMessages) : 0);
    const previous =
      request.continuation && this.contextSession === sessionId ? (this.mainContextTokens ?? 0) : 0;
    const input = Math.max(messages + tools + calls + extra, previous + extra);
    const context = { version: ++this.contextVersion, input, outputChars: 0 };
    this.contextSession = sessionId;
    this.mainContextTokens = input;
    this.notify();
    return context;
  }

  private addContextOutput(context: ContextRun | undefined, chars: number): void {
    if (!context || context.version !== this.contextVersion || !chars) return;
    context.outputChars += chars;
    this.mainContextTokens = context.input + Math.ceil(context.outputChars / 4);
  }

  private finishContext(
    context: ContextRun | undefined,
    usage: { inputTokens?: unknown; outputTokens?: unknown } | undefined,
  ): void {
    if (!context || context.version !== this.contextVersion || !usage) return;
    const input = reportedTokenCount(usage.inputTokens);
    const output = reportedTokenCount(usage.outputTokens);
    if (input === null || input === 0) return;
    this.mainContextTokens = input + (output ?? 0);
    context.input = input;
    context.outputChars = (output ?? 0) * 4;
    this.notify();
  }

  private noteOutput(sessionId: string, chars: number): void {
    if (chars === 0) return;
    const limit = Number.MAX_SAFE_INTEGER;
    this.streamedOutputChars = Math.min(limit, this.streamedOutputChars + chars);
    this.streamedOutputCharsBySession[sessionId] = Math.min(
      limit,
      (this.streamedOutputCharsBySession[sessionId] ?? 0) + chars,
    );
    this.notify();
  }
}

interface ContextRun {
  version: number;
  input: number;
  outputChars: number;
}

function newRecord(startedAt: Date): StageRecord {
  return {
    startedAt,
    endedAt: startedAt,
    requests: 0,
    limitedRequests: 0,
    extractionRequests: 0,
    limitedExtractionRequests: 0,
  };
}

function sum(usage: TokenUsage, input: number | null, output: number | null): TokenUsage {
  return {
    inputTokens: usage.inputTokens + (input ?? 0),
    outputTokens: usage.outputTokens + (output ?? 0),
  };
}
