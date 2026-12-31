import type { ChatWebEmbedOptions } from "@application/ports";
import type { EmbeddingProviderClient } from "@core/agent/protocol";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ConcurrencyLimiter } from "@shared";
import type { ChatWebPageFiles } from "./ChatWebPageFiles";
import {
  linkChatWebAbort,
  type ChatWebEmbeddingJob,
  type ChatWebPageJobs,
  type ChatWebWrite,
} from "./ChatWebPageJobs";
import { embedWebPage, type ChatWebEmbedding, type ChatWebPageVectors } from "./ChatWebPageVectors";

export interface ChatWebEmbedderContext {
  files: ChatWebPageFiles;
  vectors: ChatWebPageVectors;
  jobs: ChatWebPageJobs;
  limiter: ConcurrencyLimiter;
  background(): AbortSignal;
  generation(): number;
  isCurrentModel(model: string): boolean;
  mcpEmbedAllowed(serverId: string): boolean;
  write<T>(
    run: (pages: Map<string, ChatWebPageRecord>, write: ChatWebWrite) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T | undefined>;
  enforceQuota(page: ChatWebPageRecord, write: ChatWebWrite): Promise<void>;
  onWarning(error: unknown): void;
}

type PageAllowed = (page: ChatWebPageRecord) => boolean;

/** Embeds stored pages, sharing one job per page and dropping results that became stale. */
export class ChatWebPageEmbedder {
  constructor(private readonly context: ChatWebEmbedderContext) {}

  start(
    evidenceId: string,
    config: ChatWebEmbedding,
    signal?: AbortSignal,
    options?: ChatWebEmbedOptions,
    allowed?: PageAllowed,
  ): Promise<void> {
    const { jobs, limiter } = this.context;
    const running = jobs.embeddings.get(evidenceId);
    if (
      running?.model === config.key &&
      (running.generation === undefined || running.generation === this.context.generation())
    ) {
      return running.promise;
    }
    const linked = linkChatWebAbort(this.context.background(), signal);
    const embed = () => this.embedCurrent(evidenceId, config, linked.signal, job, allowed);
    const job: ChatWebEmbeddingJob = {
      model: config.key,
      abort: linked.abort,
      promise: Promise.resolve()
        .then(() => (options?.background ? limiter.run(embed, linked.signal) : embed()))
        .catch((error: unknown) => {
          if (!linked.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
            this.context.onWarning(error);
          }
        })
        .finally(linked.dispose),
    };
    jobs.watch(jobs.embeddings, evidenceId, job, job.promise);
    jobs.expect(job.promise, options);
    return job.promise;
  }

  private async embedCurrent(
    evidenceId: string,
    config: ChatWebEmbedding,
    signal: AbortSignal,
    job: ChatWebEmbeddingJob,
    allowed?: PageAllowed,
  ): Promise<void> {
    const { files, vectors, jobs } = this.context;
    const isCurrent = () =>
      jobs.embeddings.get(evidenceId) === job && this.context.isCurrentModel(config.key);
    const source = await this.context.write(async (pages) => {
      if (!isCurrent()) return;
      if (
        !Number.isSafeInteger(config.chunkSize) ||
        config.chunkSize <= 0 ||
        !Number.isSafeInteger(config.batchSize) ||
        config.batchSize <= 0
      ) {
        throw new Error("Invalid chat web page embedding settings.");
      }
      const page = pages.get(evidenceId);
      if (!page || page.state === "failed") return;
      if (page.mcp && !(page.mcp.embed && this.context.mcpEmbedAllowed(page.mcp.serverId))) return;
      if (allowed && !allowed(page)) return;
      const existing = await vectors.existing(config.key);
      if (existing && (await files.load()).get(evidenceId)?.state === "indexed") return;
      const text = await files.text(evidenceId);
      if (!text) return;
      job.hasReadText = true;
      job.generation = this.context.generation();
      return { page, text };
    }, signal);
    if (!source || signal.aborted || !isCurrent()) return;
    const { page: embedded, text } = source;
    const client = whileCurrent(config.client, isCurrent);
    const chunks = await embedWebPage(embedded, text, { ...config, client }, signal);
    if (!chunks.length || signal.aborted) return;
    await this.context.write(async (pages, write) => {
      const page = pages.get(evidenceId);
      if (
        signal.aborted ||
        !page ||
        page.version !== embedded.version ||
        page.url !== embedded.url ||
        (allowed && !allowed(page)) ||
        job.generation !== this.context.generation() ||
        !isCurrent()
      )
        return;
      await vectors.write(page, chunks, {
        embeddingModel: config.key,
        embeddingDimensions: chunks[0].embedding.length,
      });
      if (signal.aborted) return;
      const current = (await files.load()).get(evidenceId) ?? page;
      await files.update([{ ...current, state: "indexed", chunks: chunks.length }]);
      await this.context.enforceQuota(page, write);
    }, signal);
  }
}

/** Refuses further embedding requests once the job that sends them is no longer current. */
function whileCurrent(
  client: EmbeddingProviderClient,
  isCurrent: () => boolean,
): EmbeddingProviderClient {
  return {
    listModels: () => client.listModels(),
    embed: async (request) => {
      if (!isCurrent()) {
        throw new DOMException("The embedding job is no longer current.", "AbortError");
      }
      return client.embed(request);
    },
  };
}
