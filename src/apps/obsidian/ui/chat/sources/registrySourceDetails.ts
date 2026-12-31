import { setIcon } from "obsidian";

import { attachedDisplayPath, isAttachedFilePath } from "@core/chat/attachedFile";
import type { Translate } from "@adapters/i18n";
import type { ConversationEvidenceRevision, ConversationSource } from "@core/chat/sourceRegistry";
import type { RetrievedChunk } from "@core/model";
import { mcpSourceDisplay } from "@core/retrieval";
import { mcpOriginNote } from "../citations/citationFormatting";
import type { ChatSourceSearchProjection } from "./registrySourceProjection";

export const CHAT_SOURCE_USAGE_RENDER_BATCH = 25;
const MAX_DISPLAY_IDENTITY_CHARACTERS = 240;
const MAX_DISPLAY_REVISION_ID_CHARACTERS = 120;
const MAX_DISPLAY_TOPICS_CHARACTERS = 512;
const MAX_DISPLAY_MESSAGE_ID_CHARACTERS = 120;

export interface RevisionActions {
  targetRevisionId?: string;
  onNavigateMessage: (messageId: string) => void;
  onOpenChunk: (chunk: RetrievedChunk) => void;
}

export function renderSourceRevision(
  container: HTMLElement,
  entry: ChatSourceSearchProjection,
  t: Translate,
  options: RevisionActions,
): void {
  const revisionDetails = container.createEl("details", {
    cls: "attest-chat-sources-modal__revision",
    attr: {
      "data-revision-id": boundedDisplayText(entry.revision.id, MAX_DISPLAY_REVISION_ID_CHARACTERS),
    },
  });
  revisionDetails.open = entry.revision.id === options.targetRevisionId;
  revisionDetails.toggleClass("is-targeted", revisionDetails.open);
  revisionDetails.createEl("summary", {
    text: t("chat.sources.revision", {
      id: boundedDisplayText(entry.revision.id, MAX_DISPLAY_REVISION_ID_CHARACTERS),
      status: t(`chat.sources.status.${entry.revision.status}`),
      date: new Date(entry.revision.capturedAt).toLocaleString(),
    }),
  });
  const renderBody = (): void => {
    if (revisionDetails.dataset.bodyRendered === "true") return;
    revisionDetails.dataset.bodyRendered = "true";
    revisionDetails.createDiv({
      cls: "attest-chat-sources-modal__topics",
      text: t("chat.sources.topics", {
        topics: boundedDisplayText(entry.topics, MAX_DISPLAY_TOPICS_CHARACTERS) || "—",
      }),
    });
    renderOpenSourceAction(revisionDetails, entry.revision, t, options.onOpenChunk);
    renderRevisionUsages(revisionDetails, entry.revision, t, options.onNavigateMessage);
  };
  revisionDetails.addEventListener("toggle", () => {
    if (revisionDetails.open) renderBody();
  });
  if (revisionDetails.open) renderBody();
}

export function renderSourceIdentity(
  container: HTMLElement,
  source: ConversationSource,
  firstChunk: RetrievedChunk | undefined,
  onOpenChunk: (chunk: RetrievedChunk) => void,
  t: Translate,
): void {
  const identity = container.createDiv({ cls: "attest-chat-sources-modal__identity" });
  if (isAttachedFilePath(source.identity.canonicalKey)) {
    setIcon(identity.createSpan({ attr: { "aria-hidden": "true" } }), "monitor");
    identity.createSpan({
      text: boundedDisplayText(
        attachedDisplayPath(source.identity.canonicalKey),
        MAX_DISPLAY_IDENTITY_CHARACTERS,
      ),
    });
    return;
  }
  const mcp = firstChunk && mcpSourceDisplay(firstChunk.source);
  if (mcp) container.createDiv({ text: mcpOriginNote(mcp, t), cls: "attest-chat-index__status" });
  const displayIdentity = boundedDisplayText(
    mcp ? mcp.label : source.identity.canonicalKey,
    MAX_DISPLAY_IDENTITY_CHARACTERS,
  );
  const externalUrl = mcp
    ? (mcp.href ?? null)
    : source.identity.kind === "web"
      ? normalizeExternalUrl(source.identity.canonicalKey)
      : null;
  if (!externalUrl) {
    if (source.identity.kind === "web" || !firstChunk) {
      identity.setText(displayIdentity);
      return;
    }

    const link = identity.createEl("a", {
      cls: "internal-link",
      text: displayIdentity,
      href: source.identity.canonicalKey,
      attr: { "data-href": source.identity.canonicalKey },
    });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpenChunk(firstChunk);
    });
    return;
  }

  identity.createEl("a", {
    text: displayIdentity,
    href: externalUrl,
    attr: { target: "_blank", rel: "noopener noreferrer" },
  });
}

/** Renders the action that opens the revision's underlying note, PDF, or page. */
function renderOpenSourceAction(
  revisionDetails: HTMLElement,
  revision: ConversationEvidenceRevision,
  t: Translate,
  onOpenChunk: (chunk: RetrievedChunk) => void,
): void {
  const chunk = revision.chunks[0];
  if (!chunk || (chunk.source.kind !== "web" && isAttachedFilePath(chunk.source.path))) return;
  const mcp = mcpSourceDisplay(chunk.source);
  if (mcp && !mcp.href) return;
  const button = revisionDetails.createEl("button", {
    cls: "attest-chat-sources-modal__open-source",
    text: t("chat.sources.openSource"),
    attr: { type: "button", "aria-label": t("chat.sources.openSource") },
  });
  button.addEventListener("click", () => onOpenChunk(chunk));
}

function normalizeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function renderRevisionUsages(
  revisionDetails: HTMLElement,
  revision: ConversationEvidenceRevision,
  t: Translate,
  onNavigateMessage: (messageId: string) => void,
): void {
  const usages = revisionDetails.createDiv({ cls: "attest-chat-sources-modal__usages" });
  usages.createEl("strong", { text: t("chat.sources.usages", { count: revision.usages.length }) });
  const buttons = usages.createDiv({ cls: "attest-chat-sources-modal__usage-buttons" });
  const loadMore = usages.createEl("button", {
    cls: "attest-chat-sources-modal__load-more-usages",
    text: t("chat.sources.loadMoreUsages"),
    attr: { type: "button" },
  });
  let rendered = 0;
  const renderNext = (): void => {
    const end = Math.min(revision.usages.length, rendered + CHAT_SOURCE_USAGE_RENDER_BATCH);
    for (const usage of revision.usages.slice(rendered, end)) {
      const button = buttons.createEl("button", {
        text: boundedDisplayText(usage.messageId, MAX_DISPLAY_MESSAGE_ID_CHARACTERS),
        attr: { type: "button" },
      });
      button.addEventListener("click", () => onNavigateMessage(usage.messageId));
    }
    rendered = end;
    const hasMore = rendered < revision.usages.length;
    loadMore.toggleClass("is-hidden", !hasMore);
    loadMore.disabled = !hasMore;
  };
  loadMore.addEventListener("click", renderNext);
  renderNext();
}

export function boundedDisplayText(value: string, maximumCharacters: number): string {
  if (value.length <= maximumCharacters) return value;
  return `${value.slice(0, maximumCharacters - 1).trimEnd()}…`;
}

export function focusRevision(list: HTMLElement): void {
  const target = list.querySelector<HTMLElement>(
    ".attest-chat-sources-modal__revision.is-targeted",
  );
  if (!target) return;
  target.tabIndex = -1;
  target.focus();
  target.scrollIntoView?.({ block: "center" });
}
