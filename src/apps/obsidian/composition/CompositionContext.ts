import { App } from "obsidian";

import { IndexingState } from "@adapters/indexing";
import type {
  AttachedFileStore,
  ChatImageStore,
  ChatWebPagesStore,
  FileSystemPort,
  PictureServices,
} from "@application/ports";
import { PdfTextCache } from "@adapters/extractors";
import { AttestSettings, PluginDebugLogger } from "@adapters/settings";
import type { UiTranslator } from "@adapters/i18n";
import { WebSearchCache, WebSourceHealthTracker } from "@application/web";
import { VaultWarmCaches } from "./VaultWarmCaches";

export interface CompositionContext {
  app: App;
  logger: PluginDebugLogger;
  translator: UiTranslator;
  pdfTextCache: PdfTextCache;
  webSourceHealth: WebSourceHealthTracker;
  webSearchCache: WebSearchCache;
  warmCaches: VaultWarmCaches;
  fileSystem: FileSystemPort;
  isMobile?: boolean;
  webPages?: ChatWebPagesStore;
  pictures?: PictureServices;
  chatImages?: ChatImageStore;
  attachedFiles?: AttachedFileStore;
  getSettings(): AttestSettings;
  saveSettings(): Promise<void>;
  getIndexingState(profileId: string): IndexingState;
}
