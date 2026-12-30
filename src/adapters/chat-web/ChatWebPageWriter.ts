import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ChatWebFileTransaction } from "./ChatWebFileTransaction";
import type { ChatWebPageCitations } from "./ChatWebPageCitations";
import type { ChatWebPageFiles, InvalidManifestPolicy } from "./ChatWebPageFiles";
import { linkChatWebAbort, type ChatWebPageJobs, type ChatWebWrite } from "./ChatWebPageJobs";
import type { ChatWebPageQuota } from "./ChatWebPageQuota";
import type { ChatWebPageVectors } from "./ChatWebPageVectors";

export interface ChatWebWriterContext {
  transaction: ChatWebFileTransaction;
  files: ChatWebPageFiles;
  vectors: ChatWebPageVectors;
  citations: ChatWebPageCitations;
  quota: ChatWebPageQuota;
  jobs: ChatWebPageJobs;
  background(): AbortSignal;
  forgetPage(evidenceId: string): void;
  onWarning(error: unknown): void;
}

export type ChatWebWriteRun<T> = (
  pages: Map<string, ChatWebPageRecord>,
  write: ChatWebWrite,
) => Promise<T>;

/** Serializes one chat's writes, commits them as one change and reports the size they leave. */
export class ChatWebPageWriter {
  constructor(private readonly context: ChatWebWriterContext) {}

  write<T>(
    run: ChatWebWriteRun<T>,
    signal?: AbortSignal,
    written?: (bytes: number) => Promise<void>,
    invalidManifest: InvalidManifestPolicy = "discard",
  ): Promise<T | undefined> {
    const { transaction, files, vectors, citations, quota, jobs } = this.context;
    let size: number | undefined;
    const linked = linkChatWebAbort(this.context.background(), signal);
    const writeSignal = linked.signal;
    return transaction
      .enqueue(async () => {
        if (writeSignal.aborted) return;
        await citations.reconcile(invalidManifest === "reject");
        const writable = await files.prepareWrite(writeSignal, invalidManifest);
        if (!writable || writeSignal.aborted) return;
        quota.begin(linked.abort);
        const write: ChatWebWrite = { removed: new Set() };
        let result: T | undefined;
        let committed = false;
        let changed = false;
        try {
          committed = await transaction.run(
            async () => {
              result = await run(await files.load(), write);
              return !write.declined;
            },
            writeSignal,
            () => (changed = true),
            invalidManifest === "reject" ? files.pruneGuard() : undefined,
          );
        } finally {
          quota.end();
          if (!committed) {
            files.forget();
            vectors.forget();
          }
        }
        if (!committed) return;
        const stale = write.staleEmbedding;
        if (stale && jobs.embeddings.get(stale.id) === stale.job) {
          jobs.embeddings.delete(stale.id);
          stale.job.abort();
        }
        for (const evidenceId of write.removed) {
          if (files.isRemoved(evidenceId)) citations.delete(evidenceId);
          this.context.forgetPage(evidenceId);
          jobs.embeddings.delete(evidenceId);
        }
        if (write.changed) this.context.forgetPage(write.changed);
        if (write.cite) citations.delete(write.cite);
        if (changed && written) {
          size = await quota.size().catch((error: unknown) => {
            this.context.onWarning(error);
            return undefined;
          });
        }
        return result;
      }, "write")
      .finally(linked.dispose)
      .then(async (result) => {
        if (size !== undefined) await written?.(size);
        return result;
      });
  }
}
