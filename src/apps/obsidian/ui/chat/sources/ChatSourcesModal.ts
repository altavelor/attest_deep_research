import { TFile, type App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { ChatWebPages } from "@application/ports";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { ChatPageReader } from "./ChatPageReader";
import type { ChatSourcesStatus } from "./chatSourcesStatus";
import { IndexedSourcesView } from "./IndexedSourcesView";
import { RegistrySourcesModal } from "./RegistrySourcesModal";
import type { RevisionActions } from "./registrySourceDetails";

export { CHAT_SOURCE_RENDER_BATCH } from "./RegistrySourcesModal";
export { CHAT_SOURCE_USAGE_RENDER_BATCH } from "./registrySourceDetails";
export {
  MAX_CHAT_SOURCE_SEARCH_CHARS_PER_REVISION,
  buildBoundedSearchText,
  buildChatSourceSearchProjection,
} from "./registrySourceProjection";

type ModalOptions = RevisionActions & {
  pages?: ChatWebPages;
  status?: () => ChatSourcesStatus;
  reader?: Pick<ChatPageReader, "readAgain">;
  limitMb?: number;
  logError?(error: unknown): void;
  onClosed?(): void;
};

export class ChatSourcesModal extends RegistrySourcesModal {
  private indexed?: IndexedSourcesView;

  constructor(
    app: App,
    registry: ConversationSourceRegistry,
    t: Translate,
    getDirection: () => "ltr" | "rtl",
    private readonly indexOptions: ModalOptions,
  ) {
    super(app, registry, t, getDirection, indexOptions);
  }

  override onOpen(): void {
    const { pages, status } = this.indexOptions;
    if (!pages || !status) {
      super.onOpen();
      return;
    }
    this.modalEl.setAttr("dir", this.getDirection());
    this.modalEl.addClass("attest-chat-sources-modal-host", "attest-chat-index-host");
    this.contentEl.addClass("attest-chat-index");
    this.indexed = new IndexedSourcesView(this.contentEl, this.registry, this.t, {
      ...this.indexOptions,
      pages,
      status,
      modifiedAt: (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file.stat.mtime : undefined;
      },
      onNavigateMessage: (messageId) => {
        this.close();
        this.options.onNavigateMessage(messageId);
      },
    });
  }

  refreshStatus(): void {
    this.indexed?.refreshStatus();
  }

  override onClose(): void {
    this.indexed?.close();
    this.indexed = undefined;
    super.onClose();
    this.indexOptions.onClosed?.();
  }
}
