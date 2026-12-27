import {
  ChatWebCopyDestinationExistsError,
  type ChatWebDownload,
  type ChatWebHit,
  type ChatWebPages,
  type ChatWebPagesStore,
} from "@application/ports";
import { matchesPruneCandidate, type ChatWebPageRecord } from "@core/chat/chatWebPage";
import { findInText, hostAllowed } from "@core/web";

type FakePage = ChatWebPageRecord & { text: string };

export function fakeChatWebPages(maxPageChars = 4_000_000, now = () => new Date()): ChatWebPages {
  return buildFakeChatWebPages(new Map(), maxPageChars, now);
}

export function fakeChatWebPagesStore(maxPageChars = 4_000_000): ChatWebPagesStore {
  const chats = new Map<string, { entries: Map<string, FakePage>; pages: ChatWebPages }>();
  return {
    open: (id) => {
      const existing = chats.get(id);
      if (existing) return existing.pages;
      const entries = new Map<string, FakePage>();
      const pages = buildFakeChatWebPages(entries, maxPageChars);
      chats.set(id, { entries, pages });
      return pages;
    },
    copy: async (from, to) => {
      if (chats.has(to)) throw new ChatWebCopyDestinationExistsError();
      const source = chats.get(from);
      if (!source) return { created: false };
      const entries = structuredClone(source.entries);
      chats.set(to, { entries, pages: buildFakeChatWebPages(entries, maxPageChars) });
      return { created: true };
    },
    delete: async (id) => {
      chats.delete(id);
    },
    dispose: () => chats.clear(),
  };
}

function buildFakeChatWebPages(
  entries: Map<string, FakePage>,
  maxPageChars: number,
  now = () => new Date(),
): ChatWebPages {
  const downloads = new Map<string, ChatWebDownload>();
  const jobs = new Set<Promise<void>>();
  return {
    maxPageChars,
    background: new AbortController().signal,
    save: async (input, _signal, options) => {
      const date = now().toISOString();
      const entry = {
        ...input,
        fetchedAt: date,
        usedAt: date,
        cited: entries.get(input.evidenceId)?.cited === true || options?.cited === true,
        state: "words-only" as const,
        chars: input.text.length,
        bytes: input.text.length,
        chunks: 0,
      };
      entries.set(input.evidenceId, entry);
      return entry;
    },
    embed: async () => {},
    expect: (job) => {
      jobs.add(job);
      const done = () => jobs.delete(job);
      void job.then(done, done);
    },
    track: (id, job) => {
      if (downloads.has(id)) return;
      downloads.set(id, job);
      const done = () => {
        if (downloads.get(id) === job) downloads.delete(id);
      };
      void job.then(done, done);
    },
    pending: (id) => downloads.get(id),
    settle: async () => {
      await Promise.allSettled(jobs);
      return { pending: jobs.size };
    },
    recordFailure: async () => {},
    get: async (id) => entries.get(id),
    text: async (id) => entries.get(id)?.text,
    list: async () => [...entries.values()],
    search: async (query, { evidenceIds, hosts = [], limit }) => {
      const hits: ChatWebHit[] = [];
      for (const page of entries.values()) {
        if (
          (evidenceIds && !evidenceIds.includes(page.evidenceId)) ||
          !hostAllowed(page.url, hosts) ||
          !hostAllowed(page.finalUrl, hosts)
        )
          continue;
        for (const { offset, length, score } of findInText(page.text, query, "keywords", 250)) {
          hits.push({
            evidenceId: page.evidenceId,
            offset,
            score,
            text: page.text.slice(offset, offset + length),
          });
        }
      }
      return { hits: hits.sort((a, b) => b.score - a.score).slice(0, limit), matches: "words" };
    },
    markRead: async (id) => {
      const page = entries.get(id);
      if (page) page.status = "read";
    },
    markUsed: async () => {},
    markCited: async (ids) => {
      for (const id of ids) {
        const page = entries.get(id);
        if (page) page.cited = true;
      }
    },
    remove: async (id) => {
      entries.delete(id);
      downloads.delete(id);
    },
    pruneUnchanged: async (candidates) => {
      let removed = 0;
      for (const candidate of candidates) {
        const page = entries.get(candidate.evidenceId);
        if (page && !downloads.has(page.evidenceId) && matchesPruneCandidate(page, candidate)) {
          entries.delete(page.evidenceId);
          removed += 1;
        }
      }
      return removed;
    },
    clear: async () => {
      entries.clear();
    },
    size: async () => [...entries.values()].reduce((size, page) => size + page.bytes, 0),
  };
}
