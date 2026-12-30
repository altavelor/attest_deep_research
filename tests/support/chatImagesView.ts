import type { WorkspaceLeaf as ObsidianWorkspaceLeaf } from "obsidian";

import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { FileChatFilesLifecycle } from "@adapters/filesystem/FileChatFilesLifecycle";
import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import { createTranslator } from "@adapters/i18n";
import type { ImageNormalizer } from "@application/ports";
import {
  ATTEST_CHAT_VIEW_TYPE,
  AttestChatView,
  type AttestChatViewServices,
} from "@apps/obsidian/ui/chat/AttestChatView";
import { settle } from "./async";
import { createTestSessionManager, gatedResearch } from "./chatSessions";
import { pngBytes } from "./imageBytes";
import { MemoryFileSystem } from "./memoryFileSystem";
import { App, View } from "./obsidian";

export function imageFile(name: string, bytes: Uint8Array<ArrayBuffer> = pngBytes(40, 30)): File {
  return new File([bytes], name, { type: "image/png" });
}

/**
 * Keeps the bytes as they are, so what is stored can be compared with what was chosen, and
 * refuses a picture it was not asked to re-encode, which would keep its metadata.
 */
const keepingNormalizer: ImageNormalizer = {
  async prepare({ bytes }, options) {
    if (!options?.reencode) {
      return { ok: false, code: "image-undecodable", message: "Metadata would be kept." };
    }
    return {
      ok: true,
      image: {
        mimeType: "image/png",
        base64: btoa(String.fromCharCode(...bytes)),
        width: 40,
        height: 30,
        byteLength: bytes.byteLength,
      },
    };
  },
};

function dispatched(target: Element, type: string, key: string, data: object): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, key, { value: data });
  target.dispatchEvent(event);
  return event;
}

/** An open chat view over in-memory stores, with what a user can do to attach pictures. */
export async function openImageChat(options: { quotaBytes?: number } = {}) {
  const fileSystem = new MemoryFileSystem();
  const images = new FileChatImageStore({
    fileSystem,
    ...(options.quotaBytes ? { quotaBytes: options.quotaBytes } : {}),
  });
  const files = new FileAttachedFileStore({ fileSystem });
  const research = gatedResearch();
  const { manager, repository } = createTestSessionManager({
    chatImages: images,
    chatFiles: new FileChatFilesLifecycle({ images, files }),
    createResearchService: research.service,
  });
  const model = { sees: true };
  const services: AttestChatViewServices = {
    createResearchService: research.service,
    isWebSearchEnabled: () => true,
    getChatModel: () => "model",
    getAvailableChatModels: () => ["model"],
    getChatModelProfiles: () => [{ id: "model", name: "Model", supportsImages: model.sees }],
    getDefaultChatModelProfileId: () => "model",
    getDefaultIndexProfileId: () => "index",
    getDefaultSearchMode: () => "indexOnly",
    getDefaultResearchMode: () => "instant",
    getIndexProfiles: () => [{ id: "index", name: "Index", isIndexed: true }],
    getChatSourcesStatus: () => ({
      web: { kind: "off" },
      vault: { searched: true, indexName: "Index" },
    }),
    getIndexSearchEmbedderWarning: () => undefined,
    openIndexSettings: () => {},
    openSetup: () => {},
    hasUsableIndex: () => true,
    getMcpServers: () => [],
    checkMcpServer: async () => {},
    openMcpSettings: () => {},
    searchIndex: async () => ({ chunks: [] }),
    attachedFiles: files,
    chatImages: images,
    imageNormalizer: keepingNormalizer,
    sessions: manager,
    listSavedChats: () => repository.listChats(),
    loadSavedChat: (id) => repository.loadChat(id),
    renameSavedChat: async () => {},
    setSavedChatFavorite: async () => {},
    getTranslator: () => createTranslator("en"),
    isDebugMode: () => false,
    shouldIncludeActiveFileContext: () => false,
  };
  const app = new App();
  app.workspace.registerViewFactory(
    ATTEST_CHAT_VIEW_TYPE,
    (leaf) =>
      new AttestChatView(leaf as unknown as ObsidianWorkspaceLeaf, services) as unknown as View,
  );
  const leaf = app.workspace.createLeaf();
  await leaf.setViewState({ type: ATTEST_CHAT_VIEW_TYPE });
  const view = leaf.view as unknown as AttestChatView;
  const root = view.contentEl;
  document.body.append(root);

  const one = <T extends Element>(selector: string, host: ParentNode = root): T => {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`missing element: ${selector}`);
    return element;
  };
  const textarea = () => one<HTMLTextAreaElement>("textarea.attest-chat__input");
  const names = (selector: string) =>
    Array.from(root.querySelectorAll(selector), (element) => element.getAttribute("aria-label"));

  return {
    view,
    manager,
    repository,
    fileSystem,
    research,
    model,
    one,
    textarea,
    pending: () => names(".attest-chat__form .attest-chat__image-open"),
    sent: () => names(".attest-chat__message .attest-chat__image-open"),
    storedImages: () =>
      fileSystem.filePaths().filter((path) => path.startsWith(".attest/chat-images")),
    async paste(pasted: File[], text = "", target: Element = textarea()) {
      const event = dispatched(target, "paste", "clipboardData", {
        files: pasted,
        getData: () => text,
      });
      await settle();
      return event;
    },
    async drop(dropped: File[]) {
      const panel = one(".attest-chat__composer-panel");
      const transfer = { types: ["Files"], items: [], files: dropped };
      dispatched(panel, "dragover", "dataTransfer", transfer);
      const event = dispatched(panel, "drop", "dataTransfer", transfer);
      await settle();
      return event;
    },
    async choose(chosen: File[]) {
      one<HTMLButtonElement>(".attest-chat__model-row .attest-chat__icon-button").click();
      await settle();
      const input = one<HTMLInputElement>('input[type="file"]', document.body);
      Object.defineProperty(input, "files", { value: chosen, configurable: true });
      input.dispatchEvent(new Event("change"));
      const rows = Array.from(
        document.body.querySelectorAll(".attest-add-to-request__row"),
        (row) => row.textContent,
      );
      one<HTMLButtonElement>(".attest-context-picker__actions .mod-cta", document.body).click();
      await settle();
      return rows;
    },
    async send(question: string) {
      textarea().value = question;
      textarea().dispatchEvent(new Event("input"));
      one<HTMLButtonElement>("button.attest-chat__submit").click();
      await settle();
    },
  };
}
