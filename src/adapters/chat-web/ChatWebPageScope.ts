import { RetrieverRefusal } from "@application/contracts";
import type { ChatWebPages } from "@application/ports";
import { validatePublicWebUrl, webEvidenceId, type EvidenceRegistry } from "@application/sources";
import {
  storedMcpOrigin,
  type ChatWebPageFragment,
  type ChatWebPageRecord,
} from "@core/chat/chatWebPage";
import type { WebSourceReference } from "@core/model";
import { isMcpSourceUrl } from "@core/retrieval";
import { hostAllowed } from "@core/web";
import { sha256Hex } from "@shared/sha256";
import { ChatWebPageFragmentCache } from "./ChatWebPageFragments";
import type { ChatWebChunking } from "./ChatWebPageVectors";

const PENDING_PAGES_TIMEOUT_MS = 20_000;
const FRAGMENT_REFERENCE = /^(web:[^#]+)#(\d+)$/;

export const PAGE_UNAVAILABLE =
  "This page is not available in this chat. Load it again with load_web_pages.";

export const PAGE_NOT_FETCHED =
  "This page is not available in this chat. Fetch it again with fetch_web_page.";

export interface ChatWebPageScopeOptions {
  webPages: ChatWebPages;
  evidence: Pick<EvidenceRegistry, "canReadStoredPage" | "resolveWebResult">;
  hosts?: readonly string[];
  chunking?: () => ChatWebChunking | null;
  pageFilter?: (page: ChatWebPageRecord) => boolean;
}

export interface OpenedChatWebPage {
  record: ChatWebPageRecord;
  text: string;
  fragments: readonly ChatWebPageFragment[];
}

export function findLastFragment(
  fragments: readonly ChatWebPageFragment[],
  matches: (fragment: ChatWebPageFragment) => boolean,
): ChatWebPageFragment | undefined {
  return [...fragments].reverse().find(matches);
}

/**
 * Tells whether both addresses of a stored page are public and on the allowed hosts. A page whose
 * text an MCP server supplied has an internal address and no host, so it is visible only when no
 * host list narrows the run.
 */
export function isVisibleStoredPage(page: ChatWebPageRecord, hosts: readonly string[]): boolean {
  if (page.mcp || isMcpSourceUrl(page.url)) {
    return (
      page.mcp !== undefined &&
      isMcpSourceUrl(page.url) &&
      isMcpSourceUrl(page.finalUrl) &&
      hosts.length === 0
    );
  }
  const url = validatePublicWebUrl(page.url);
  const finalUrl = validatePublicWebUrl(page.finalUrl);
  return url.ok && finalUrl.ok && hostAllowed(url.url, hosts) && hostAllowed(finalUrl.url, hosts);
}

export function pageNotInSession(): RetrieverRefusal {
  return new RetrieverRefusal("page-not-in-session", PAGE_UNAVAILABLE);
}

export function invalidPageCursor(): RetrieverRefusal {
  return new RetrieverRefusal(
    "invalid-cursor",
    "The cursor no longer matches the listing; call again without it.",
  );
}

/** Returns the headings a model may read for a fragment of a stored page; text an MCP server supplied has none, as its headings are its own text. */
export function shownHeadingPath(record: ChatWebPageRecord, headingPath: string[]): string[] {
  return record.mcp ? [] : headingPath;
}

/** Marks a cursor with the page state it was issued for, so a changed page refuses it. */
export function pageVersionTag(page: ChatWebPageRecord): string {
  return sha256Hex(`${page.evidenceId}\n${page.version}`).slice(0, 16);
}

export function pageSource(page: ChatWebPageRecord, snippet = ""): WebSourceReference {
  return {
    id: page.evidenceId,
    kind: "web",
    title: page.title,
    url: page.url,
    snippet,
    retrievedAt: page.fetchedAt,
    wasContentFetched: true,
    ...(page.mcp ? { mcp: storedMcpOrigin(page.mcp) } : {}),
  };
}

/** Returns the address a model named as the stored page's address, or undefined when no page of the run can have it. */
function allowedAddress(address: string, hosts: readonly string[]): string | undefined {
  if (isMcpSourceUrl(address)) return hosts.length === 0 ? address : undefined;
  const url = validatePublicWebUrl(address);
  return url.ok && hostAllowed(url.url, hosts) ? url.url : undefined;
}

/** The stored pages one run may see, under its host allow-list, and how they are opened. */
export class ChatWebPageScope {
  private readonly fragments = new ChatWebPageFragmentCache();

  constructor(private readonly options: ChatWebPageScopeOptions) {}

  get webPages(): ChatWebPages {
    return this.options.webPages;
  }

  get hosts(): readonly string[] {
    return this.options.hosts ?? [];
  }

  /** Waits for pages still being processed, only the named one if any, and counts the rest. */
  async settle(address?: string, signal?: AbortSignal): Promise<number> {
    const { webPages } = this.options;
    const hosts = this.hosts;
    const url = address === undefined ? undefined : allowedAddress(address, hosts);
    if (address !== undefined && url === undefined) throw pageNotInSession();
    const waited = await webPages.settle({
      timeoutMs: PENDING_PAGES_TIMEOUT_MS,
      hosts,
      ...(url ? { evidenceIds: [webEvidenceId(url)] } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!url) return waited.pending;
    return (await webPages.settle({ timeoutMs: 0, hosts })).pending;
  }

  /** Lists the visible pages that pass the run's page filter, in address order. */
  async pages(): Promise<ChatWebPageRecord[]> {
    return (await this.options.webPages.list())
      .filter(
        (page) =>
          page.state !== "failed" &&
          isVisibleStoredPage(page, this.hosts) &&
          (this.options.pageFilter?.(page) ?? true) &&
          this.options.evidence.canReadStoredPage(page, { allowRefresh: true }),
      )
      .sort((a, b) => a.url.localeCompare(b.url) || a.evidenceId.localeCompare(b.evidenceId));
  }

  named(pages: readonly ChatWebPageRecord[], address: string): ChatWebPageRecord | undefined {
    const wanted = isMcpSourceUrl(address) ? undefined : validatePublicWebUrl(address);
    if (wanted && !wanted.ok) return undefined;
    const is = (url: string): boolean => {
      if (!wanted) return url === address;
      const stored = validatePublicWebUrl(url);
      return stored.ok && stored.url === wanted.url;
    };
    return pages.find((page) => is(page.url)) ?? pages.find((page) => is(page.finalUrl));
  }

  /**
   * Opens a page with the text stored for the same version and addresses. A page refreshed while
   * its text was read is taken again once, and is opened only if the refreshed record is visible.
   */
  async open(record: ChatWebPageRecord): Promise<OpenedChatWebPage | undefined> {
    const { webPages, evidence, chunking } = this.options;
    let current = record;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const text = await webPages.text(current.evidenceId);
      const latest = await webPages.get(current.evidenceId);
      if (text === undefined || !latest) return undefined;
      if (
        latest.version !== current.version ||
        latest.url !== current.url ||
        latest.finalUrl !== current.finalUrl
      ) {
        if (!isVisibleStoredPage(latest, this.hosts)) return undefined;
        current = latest;
        continue;
      }
      if (!evidence.canReadStoredPage({ ...current, text }, { allowRefresh: true })) {
        return undefined;
      }
      return {
        record: current,
        text,
        fragments: this.fragments.read(current, text, chunking?.() ?? null),
      };
    }
    return undefined;
  }

  /** Opens the visible page with an address, or refuses it. */
  async openNamed(address: string): Promise<OpenedChatWebPage> {
    const record = this.named(await this.pages(), address);
    const page = record && (await this.open(record));
    if (!page) throw pageNotInSession();
    return page;
  }

  ownsReference(reference: string): boolean {
    return (
      reference.startsWith("web:") ||
      reference.startsWith("result_") ||
      this.options.evidence.resolveWebResult(reference) !== undefined
    );
  }

  /** Opens the fragment a fragment id names, or the first one of a page or result id. */
  async openFragment(reference: string): Promise<{ page: OpenedChatWebPage; index: number }> {
    const [, pageId, offset] = FRAGMENT_REFERENCE.exec(reference) ?? [];
    const id =
      pageId ??
      (reference.startsWith("web:")
        ? reference
        : this.options.evidence.resolveWebResult(reference)?.evidenceId);
    const record = (await this.pages()).find((page) => page.evidenceId === id);
    const page = record && (await this.open(record));
    const index =
      offset === undefined
        ? 0
        : (page?.fragments.findIndex((fragment) => fragment.start === Number(offset)) ?? -1);
    if (!page?.fragments[index]) throw pageNotInSession();
    return { page, index };
  }
}
