import type { App, Component } from "obsidian";

import type { ChainItem } from "@core/conversation";
import type { Translate } from "@adapters/i18n";
import type { WorkflowUiStore } from "./WorkflowUiStore";

export interface WorkflowRenderContext {
  app: App;
  markdownContext: Component;
  isDebugMode: boolean;
  t: Translate;
  locale?: string;
  onOpenToolOutput(item: Extract<ChainItem, { kind: "tool-call" }>): void;
  outputViewerHost?: HTMLElement;
  onOpenSubAgentSession?: (sessionId: string) => void;
  uiStore?: WorkflowUiStore;
  foldFinished?: boolean;
  requestRender?: () => void;
}

export interface WorkflowUiState {
  openThinking: Set<string>;
  openOutputKey?: string;
}
