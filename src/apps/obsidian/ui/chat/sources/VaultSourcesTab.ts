import type { Translate } from "@adapters/i18n";
import type { ChatWebPages } from "@application/ports";
import {
  VAULT_SOURCE_COLUMNS,
  VAULT_SOURCE_FILTERS,
  type ChatSourceRow,
} from "@core/chat/chatSourceRows";
import { vaultSearchStatusLine, type VaultSearchStatus } from "./chatSourcesStatus";
import type { RevisionActions } from "./registrySourceDetails";
import { renderStatusLine } from "./indexedSourcesControls";
import { renderIndexedSourceDetails } from "./indexedSourceDetails";
import { SourceList } from "./SourceList";

interface VaultSourcesTabOptions {
  revisions(): RevisionActions;
  pages: ChatWebPages;
  loading(): boolean;
}

/** The vault documents and attached files a chat used; they are managed in settings, not here. */
export class VaultSourcesTab {
  private readonly status;
  private readonly list: SourceList;

  constructor(
    container: HTMLElement,
    private readonly t: Translate,
    options: VaultSourcesTabOptions,
  ) {
    const header = container.createDiv({ cls: "attest-chat-index__header" });
    const info = header.createDiv();
    this.status = renderStatusLine(info);
    info.createDiv({ cls: "attest-chat-index__storage", text: t("chat.sources.vaultNote") });
    this.list = new SourceList(container, {
      t,
      columns: VAULT_SOURCE_COLUMNS,
      filters: VAULT_SOURCE_FILTERS,
      searchLabel: t("chat.sources.pathSearch"),
      emptyText: t("chat.sources.emptyVault"),
      loading: () => options.loading(),
      locked: () => options.loading(),
      searchInput: () => this.list.render(),
      details: (panel, row) =>
        renderIndexedSourceDetails(
          panel,
          row,
          options.pages,
          t,
          { ...options.revisions(), read: () => {}, remove: () => {} },
          false,
        ),
    });
  }

  setStatus(status: VaultSearchStatus): void {
    this.status(vaultSearchStatusLine(status, this.t));
  }

  setRows(rows: ChatSourceRow[]): void {
    this.list.setRows(rows);
    this.list.render();
  }

  render(): void {
    this.list.render();
  }

  expandRevision(revisionId: string): void {
    this.list.expandRevision(revisionId);
  }

  focusExpanded(): void {
    this.list.focusExpanded();
  }

  leave(): void {
    this.list.leave();
  }
}
