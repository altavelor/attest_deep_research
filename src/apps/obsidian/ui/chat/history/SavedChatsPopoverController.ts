import { SavedChatSummary } from "@core/chat/savedChat";
import type { ChatSessionStatus } from "@core/chat/chatSession";
import type { Translate } from "@adapters/i18n";
import { positionSavedChatsPopover, renderSavedChatsPopoverContent } from "./SavedChatsPanel";
import { applyHistorySize, bindHistoryResize, type HistorySize } from "./historyResize";
import { SavedChatListTab } from "./savedChatListState";

export interface SavedChatsPopoverControllerOptions {
  hostEl: HTMLElement;
  getSavedChats: () => SavedChatSummary[];
  getCurrentChatId: () => string | null;
  t: Translate;
  onOpenChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onToggleFavorite: (id: string) => void;
  onDeleteChat: (id: string) => void;
  getChatStatus: (id: string) => ChatSessionStatus;
  onStopChat: (id: string) => void;
  onForkChat: (id: string) => void;
  refreshSavedChats: () => Promise<void>;
}

/** Owns the saved-chat popover DOM and its outside-pointer lifecycle. */
export class SavedChatsPopoverController {
  private popoverEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private size: HistorySize | null = null;
  private listeningDocument: Document | null = null;
  private anchorEl: HTMLElement | null = null;
  private searchQuery = "";
  private activeTab: SavedChatListTab = "history";
  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node) || !this.popoverEl) return;
    if (!this.popoverEl.contains(target) && !this.anchorEl?.contains(target)) this.close();
  };

  constructor(private readonly options: SavedChatsPopoverControllerOptions) {}

  async toggle(anchorEl: HTMLElement): Promise<void> {
    if (this.popoverEl) {
      this.close();
      return;
    }
    this.anchorEl = anchorEl;
    const popoverEl = this.options.hostEl.createDiv({ cls: "attest-chat__history-popover" });
    this.popoverEl = popoverEl;
    this.bodyEl = popoverEl.ownerDocument.createElement("div");
    this.bodyEl.className = "attest-chat__history-content";
    popoverEl.append(this.bodyEl);
    applyHistorySize(popoverEl, this.size);
    bindHistoryResize(popoverEl, this.options.t("chat.savedChats.resize"), (size) => {
      this.size = size;
      applyHistorySize(popoverEl, size);
      positionSavedChatsPopover(this.options.hostEl, anchorEl, popoverEl);
    });
    this.render();
    positionSavedChatsPopover(this.options.hostEl, anchorEl, popoverEl);
    this.listeningDocument = popoverEl.ownerDocument;
    this.listeningDocument.addEventListener("pointerdown", this.onDocumentPointerDown, true);
    const shown = JSON.stringify(this.options.getSavedChats());
    await this.options.refreshSavedChats();
    if (this.popoverEl === popoverEl && JSON.stringify(this.options.getSavedChats()) !== shown) {
      this.render();
    }
  }

  render(): void {
    if (!this.bodyEl) {
      return;
    }
    renderSavedChatsPopoverContent(this.bodyEl, {
      savedChats: this.options.getSavedChats(),
      currentChatId: this.options.getCurrentChatId(),
      searchQuery: this.searchQuery,
      activeTab: this.activeTab,
      t: this.options.t,
      onSearchQueryChange: (query) => {
        this.searchQuery = query;
      },
      onTabChange: (tab) => {
        this.activeTab = tab;
        this.render();
      },
      onOpenChat: this.options.onOpenChat,
      onRenameChat: this.options.onRenameChat,
      onToggleFavorite: this.options.onToggleFavorite,
      onDeleteChat: this.options.onDeleteChat,
      getChatStatus: this.options.getChatStatus,
      onStopChat: this.options.onStopChat,
      onForkChat: this.options.onForkChat,
    });
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  close(): void {
    this.listeningDocument?.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
    this.listeningDocument = null;
    this.popoverEl?.remove();
    this.popoverEl = null;
    this.bodyEl = null;
    this.anchorEl = null;
  }
}
