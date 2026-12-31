import type { Translate } from "@adapters/i18n";
import type { ChatWebHit, ChatWebPages } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import type { ChatSourceRow } from "@core/chat/chatSourceRows";
import { prefixWithinLimit } from "@core/web";
import { mcpOriginNote } from "../citations/citationFormatting";
import {
  boundedDisplayText,
  renderSourceIdentity,
  renderSourceRevision,
  type RevisionActions,
} from "./registrySourceDetails";
import { projectChatSourceRevision } from "./registrySourceProjection";
import { loadLabelKey, sourceButton } from "./indexedSourcesControls";
import { renderStorageWords } from "./indexedSourceTags";

const PAGE_PREVIEW_CHARACTERS = 4_000;
const REVISION_BATCH = 25;

interface DetailActions extends RevisionActions {
  read(row: ChatSourceRow): void;
  remove(row: ChatSourceRow): void;
}

export function renderIndexedSourceDetails(
  parent: HTMLElement,
  row: ChatSourceRow,
  pages: ChatWebPages,
  t: Translate,
  actions: DetailActions,
  canRead: boolean,
): HTMLButtonElement[] {
  const { source, page } = row;
  const buttons: HTMLButtonElement[] = [];
  renderStorageWords(parent, row.tags, t);
  if (row.kind === "web") {
    const address = parent.createDiv({ cls: "attest-chat-sources-modal__identity" });
    const safe = validatePublicWebUrl(row.address);
    const text = boundedDisplayText(row.mcp?.label ?? row.address, 240);
    if (safe.ok) {
      address.createEl("a", { text, href: safe.url, title: row.address, attr: externalLinkAttrs });
    } else {
      address.setText(text);
    }
    if (row.mcp) {
      parent.createDiv({ cls: "attest-chat-index__status", text: mcpOriginNote(row.mcp, t) });
    }

    if (page) {
      const meta = parent.createDiv({
        cls: "attest-chat-index__metadata",
        text: t("chat.sources.pageDetails", {
          chars: page.chars.toLocaleString(),
          chunks: page.chunks.toLocaleString(),
          date: page.fetchedAt ? new Date(page.fetchedAt).toLocaleString() : "—",
        }),
      });
      if (row.tags.indexState === "processing") {
        meta.createSpan({ text: t("chat.sources.tag.processing") });
      } else if (row.tags.indexState === "words-only") {
        meta.createSpan({ text: t("chat.sources.wordsOnly") });
      }
      if (page.state === "failed" && page.error) {
        parent.createEl("p", { text: page.error, cls: "attest-chat-index__error" });
      }
      if (page.chars > 0) renderTextPreview(parent, pages, page.evidenceId, t);
    } else if (!row.mcp) {
      parent.createEl("p", {
        text: t("chat.sources.missingText"),
        cls: "attest-chat-index__status",
      });
    }

    const bar = parent.createDiv({ cls: "attest-chat-index__actions" });
    if (safe.ok) {
      bar.createEl("a", {
        text: t("chat.sources.openBrowser"),
        href: safe.url,
        attr: externalLinkAttrs,
      });
      if (canRead && !row.mcp) {
        const label = t(loadLabelKey(row.tags.storage.includes("web-index")));
        buttons.push(sourceButton(bar, label, () => actions.read(row)));
      }
    }
    if (page) {
      const remove = sourceButton(bar, t("chat.sources.removePage"), () => actions.remove(row));
      remove.addClass("attest-chat-index__danger");
      buttons.push(remove);
    }
  } else if (source) {
    renderSourceIdentity(parent, source, source.revisions[0]?.chunks[0], actions.onOpenChunk, t);
  }
  if (source?.revisions.length) renderRevisions(parent, source, t, actions);
  return buttons;
}

const externalLinkAttrs = { target: "_blank", rel: "noopener noreferrer" };

function renderTextPreview(
  parent: HTMLElement,
  pages: ChatWebPages,
  evidenceId: string,
  t: Translate,
): void {
  const container = parent.createDiv({ cls: "attest-chat-index__preview" });
  const preview = container.createDiv({
    cls: "attest-chat-index__page-text",
    attr: { "aria-live": "polite" },
  });
  let text: string | undefined;
  let rendered = 0;
  const show = sourceButton(container, t("chat.sources.showText"), () => void next());
  const next = async (): Promise<void> => {
    show.disabled = true;
    try {
      text ??= await pages.text(evidenceId);
      if (!container.isConnected) return;
      if (text === undefined) {
        preview.setText(t("chat.sources.missingText"));
        return;
      }
      const end = rendered + PAGE_PREVIEW_CHARACTERS;
      const prefix = prefixWithinLimit(text, end, () => true);
      preview.setText(prefix);
      rendered = prefix.length;
      show.setText(t("chat.sources.showMoreText"));
      if (rendered >= text.length) {
        preview.tabIndex = -1;
        if (show === show.ownerDocument.activeElement) preview.focus();
        show.hidden = true;
      }
    } catch {
      if (container.isConnected) preview.setText(t("chat.sources.indexError"));
    } finally {
      show.disabled = false;
    }
  };
}

function renderRevisions(
  parent: HTMLElement,
  source: NonNullable<ChatSourceRow["source"]>,
  t: Translate,
  actions: RevisionActions,
): void {
  const list = parent.createDiv({ cls: "attest-chat-sources-modal__revision-list" });
  const target = source.revisions.find((revision) => revision.id === actions.targetRevisionId);
  const revisions = target
    ? [target, ...source.revisions.filter((revision) => revision !== target)]
    : source.revisions;
  let rendered = 0;
  const more = sourceButton(parent, t("chat.sources.loadMoreRevisions"), () => renderNext());
  const renderNext = (): void => {
    const end = Math.min(revisions.length, rendered + REVISION_BATCH);
    for (const revision of revisions.slice(rendered, end)) {
      renderSourceRevision(list, projectChatSourceRevision(source, revision), t, actions);
    }
    rendered = end;
    if (rendered === revisions.length && more.ownerDocument.activeElement === more) {
      Array.from(list.querySelectorAll<HTMLElement>("summary")).at(-1)?.focus();
    }
    more.hidden = rendered === revisions.length;
  };
  renderNext();
}

export function renderSearchPassages(
  parent: HTMLElement,
  hits: readonly ChatWebHit[],
  t: Translate,
): void {
  const list = parent.createEl("ul", { cls: "attest-chat-index__passages" });
  for (const hit of hits) {
    const passage = list.createEl("li");
    passage.createEl("small", {
      text: t("chat.sources.passageOffset", { offset: hit.offset.toLocaleString() }),
    });
    passage.createEl("p", { text: hit.text });
  }
}
