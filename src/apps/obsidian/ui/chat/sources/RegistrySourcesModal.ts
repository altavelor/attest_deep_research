import { App, Modal } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type {
  ConversationEvidenceRevision,
  ConversationSource,
  ConversationSourceRegistry,
} from "@core/chat/sourceRegistry";
import type { RetrievedChunk } from "@core/model";
import {
  boundedDisplayText,
  focusRevision,
  renderSourceIdentity,
  renderSourceRevision,
  type RevisionActions,
} from "./registrySourceDetails";
import {
  projectChatSourceRevision,
  type ChatSourceSearchProjection,
} from "./registrySourceProjection";

export const CHAT_SOURCE_RENDER_BATCH = 50;
export const CHAT_SOURCE_SEARCH_SCAN_BATCH = 50;
const SEARCH_DEBOUNCE_MS = 150;
const MAX_DISPLAY_TITLE_CHARACTERS = 160;

export class RegistrySourcesModal extends Modal {
  private searchTimer: number | null = null;
  private workTimer: number | null = null;
  private workGeneration = 0;

  constructor(
    app: App,
    protected readonly registry: ConversationSourceRegistry,
    protected readonly t: Translate,
    protected readonly getDirection: () => "ltr" | "rtl",
    protected readonly options: {
      targetRevisionId?: string;
      onNavigateMessage(messageId: string): void;
      onOpenChunk(chunk: RetrievedChunk): void;
    },
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.setAttr("dir", this.getDirection());
    this.modalEl.addClass("attest-chat-sources-modal-host");
    this.contentEl.addClass("attest-chat-sources-modal");
    this.contentEl.createEl("h2", { text: this.t("chat.sources.title") });

    if (this.registry.sources.length === 0) {
      this.contentEl.createEl("p", { text: this.t("chat.sources.empty") });
      return;
    }

    const search = this.contentEl.createEl("input", {
      cls: "attest-chat-sources-modal__search",
      attr: {
        type: "search",
        placeholder: this.t("chat.sources.search"),
        "aria-label": this.t("chat.sources.search"),
      },
    });
    const list = this.contentEl.createDiv({ cls: "attest-chat-sources-modal__list" });
    const loadMore = this.contentEl.createEl("button", {
      cls: "attest-chat-sources-modal__load-more",
      text: this.t("chat.sources.loadMore"),
      attr: { type: "button" },
    });
    let matches: ChatSourceSearchProjection[] = [];
    let rendered = 0;
    let desired = CHAT_SOURCE_RENDER_BATCH;
    let focusTarget = this.options.targetRevisionId !== undefined;
    let cursor = createRegistryCursor(this.registry);
    let targetCursor = createRegistryCursor(this.registry);
    let targetFound = this.options.targetRevisionId === undefined;
    const sourceNodes = new Map<string, { details: HTMLDetailsElement; revisions: HTMLElement }>();

    const updateLoadMore = (): void => {
      const hasMore = rendered < matches.length || !cursor.done;
      loadMore.toggleClass("is-hidden", !hasMore);
      loadMore.disabled = !hasMore;
    };
    const renderNext = (): void => {
      const end = Math.min(matches.length, desired);
      for (const entry of matches.slice(rendered, end)) {
        renderProjectionEntry(
          list,
          sourceNodes,
          entry,
          this.t,
          {
            ...this.options,
            onNavigateMessage: (messageId) => {
              this.close();
              this.options.onNavigateMessage(messageId);
            },
            onOpenChunk: (chunk) => this.options.onOpenChunk(chunk),
          },
          Boolean(search.value),
        );
      }
      rendered = end;
      updateLoadMore();
      if (focusTarget) {
        focusTarget = false;
        focusRevision(list);
      }
    };
    const cancelWork = (): void => {
      this.workGeneration += 1;
      if (this.workTimer !== null) window.clearTimeout(this.workTimer);
      this.workTimer = null;
    };
    const rerenderMatches = (): void => {
      list.empty();
      sourceNodes.clear();
      rendered = 0;
      renderNext();
    };
    const scheduleWork = (work: () => void): void => {
      const generation = this.workGeneration;
      this.workTimer = window.setTimeout(() => {
        this.workTimer = null;
        if (generation === this.workGeneration) work();
      }, 0);
    };
    const scanTarget = (query: string): void => {
      for (let inspected = 0; inspected < CHAT_SOURCE_SEARCH_SCAN_BATCH; inspected += 1) {
        const candidate = targetCursor.next();
        if (!candidate) {
          targetFound = true;
          break;
        }
        if (candidate.revision.id !== this.options.targetRevisionId) continue;
        targetFound = true;
        const projection = projectChatSourceRevision(candidate.source, candidate.revision);
        if ((!query || projection.searchText.includes(query)) && !matches.includes(projection)) {
          matches = [
            projection,
            ...matches.filter((entry) => entry.revision.id !== projection.revision.id),
          ];
          focusTarget = true;
          rerenderMatches();
        }
        break;
      }
      if (!targetFound) scheduleWork(() => scanTarget(query));
    };
    const scanResults = (query: string): void => {
      for (
        let inspected = 0;
        inspected < CHAT_SOURCE_SEARCH_SCAN_BATCH && matches.length < desired;
        inspected += 1
      ) {
        const candidate = cursor.next();
        if (!candidate) break;
        const projection = projectChatSourceRevision(candidate.source, candidate.revision);
        const isTarget = candidate.revision.id === this.options.targetRevisionId;
        if (isTarget) targetFound = true;
        if (!query || projection.searchText.includes(query)) {
          if (isTarget) {
            matches = [
              projection,
              ...matches.filter((entry) => entry.revision.id !== projection.revision.id),
            ];
          } else {
            matches.push(projection);
          }
        }
      }
      renderNext();
      if (matches.length < desired && !cursor.done) {
        scheduleWork(() => scanResults(query));
      } else if (!targetFound) {
        scheduleWork(() => scanTarget(query));
      }
    };
    const resetResults = (): void => {
      cancelWork();
      list.empty();
      sourceNodes.clear();
      rendered = 0;
      desired = CHAT_SOURCE_RENDER_BATCH;
      matches = [];
      cursor = createRegistryCursor(this.registry);
      targetCursor = createRegistryCursor(this.registry);
      targetFound = this.options.targetRevisionId === undefined;
      focusTarget = this.options.targetRevisionId !== undefined;
      const query = search.value.trim().toLowerCase();
      scanResults(query);
    };
    loadMore.addEventListener("click", () => {
      cancelWork();
      desired += CHAT_SOURCE_RENDER_BATCH;
      scanResults(search.value.trim().toLowerCase());
    });
    search.addEventListener("input", () => {
      cancelWork();
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        resetResults();
      }, SEARCH_DEBOUNCE_MS);
    });
    resetResults();
  }

  onClose(): void {
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    if (this.workTimer !== null) window.clearTimeout(this.workTimer);
    this.searchTimer = null;
    this.workTimer = null;
    this.workGeneration += 1;
    this.contentEl.empty();
  }
}

function createRegistryCursor(registry: ConversationSourceRegistry): {
  readonly done: boolean;
  next(): { source: ConversationSource; revision: ConversationEvidenceRevision } | undefined;
} {
  let sourceIndex = 0;
  let revisionIndex = 0;
  let done = false;
  return {
    get done() {
      return done;
    },
    next() {
      while (sourceIndex < registry.sources.length) {
        const source = registry.sources[sourceIndex];
        const revision = source.revisions[revisionIndex];
        if (revision) {
          revisionIndex += 1;
          return { source, revision };
        }
        sourceIndex += 1;
        revisionIndex = 0;
      }
      done = true;
      return undefined;
    },
  };
}

function renderProjectionEntry(
  list: HTMLElement,
  sourceNodes: Map<string, { details: HTMLDetailsElement; revisions: HTMLElement }>,
  entry: ChatSourceSearchProjection,
  t: Translate,
  options: RevisionActions,
  searching: boolean,
): void {
  let sourceNode = sourceNodes.get(entry.source.id);
  if (!sourceNode) {
    const details = list.createEl("details", { cls: "attest-chat-sources-modal__source" });
    details.open = searching || entry.revision.id === options.targetRevisionId;
    details.createEl("summary", {
      text: `${boundedDisplayText(entry.source.title, MAX_DISPLAY_TITLE_CHARACTERS)} · ${entry.source.identity.kind}`,
    });
    renderSourceIdentity(details, entry.source, entry.revision.chunks[0], options.onOpenChunk, t);
    sourceNode = {
      details,
      revisions: details.createDiv({ cls: "attest-chat-sources-modal__revision-list" }),
    };
    sourceNodes.set(entry.source.id, sourceNode);
  }
  renderSourceRevision(sourceNode.revisions, entry, t, options);
}
