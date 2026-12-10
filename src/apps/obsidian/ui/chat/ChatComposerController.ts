import { setIcon } from "obsidian";

import type { ResearchSearchMode } from "@application/use-cases/research";
import type { SavedChatDeepResearch, SavedChatSettings } from "@core/chat/savedChat";
import type { ContextMode } from "@core/diagnostics";
import { DEFAULT_RESEARCH_PRESET, type ResearchPreset } from "@core/research/deepResearch";
import type { ResearchMode } from "@core/research";
import type { Translate } from "@adapters/i18n";
import { isSupportedContextDocumentPath } from "@shared";
import {
  ChatComposerRefs,
  ChatModelSelectOption,
  IndexProfileSelectOption,
  renderAttachedContext,
  renderChatComposer,
} from "./ChatComposer";
import { composerDepth } from "./chatResearchDepthDropdown";
import { contextWindowStatus } from "./chatViewStatus";
import { createMcpButton, type McpButton, type McpButtonState } from "./mcp/index";
import type { ContextWindowUsage } from "./contextWindowUsage";

export interface ChatComposerControllerOptions {
  getSettings: () => SavedChatSettings;
  getAvailableModels: () => ChatModelSelectOption[];
  getAvailableIndexes: () => IndexProfileSelectOption[];
  getContextFilePaths: () => string[];
  getResearchMode: () => ResearchMode;
  getResearch: () => SavedChatDeepResearch | undefined;
  onUpdateResearchDepth: (sessionId: string, preset: ResearchPreset) => void;
  onUpdateThinkingLevel: (sessionId: string, level: ResearchPreset) => void;
  getAttachedContextPaths: () => string[];
  getActiveFilePath: () => string | undefined;
  shouldIncludeActiveFileContext: () => boolean;
  isRunning: () => boolean;
  isLocked?: () => boolean;
  getDraft: () => string;
  onDraftChange: (draft: string) => void;
  getContextWindowUsage: () => ContextWindowUsage | null;
  getSearchUnavailableMessage: () => string | null;
  t: Translate;
  onSubmit: () => void;
  onStop: () => void;
  onOpenContextPicker: () => void;
  onRemoveContextPath: (path: string) => void;
  onUpdateModel: (model: string) => void;
  onUpdateIndex: (indexProfileId: string) => void;
  onUpdateContextMode: (contextMode: ContextMode) => void;
  onUpdateSearchMode: (searchMode: ResearchSearchMode) => void;
  onUpdateResearchMode: (mode: ResearchMode) => void;
  getActiveSubAgentCount: () => number;
  hasSubAgentRuns: () => boolean;
  onOpenSubAgents: (sessionId?: string) => void;
  getMcpButtonState: () => McpButtonState | null;
  onOpenMcp: () => void;
}

/** Owns chat-composer DOM references, rendering, and submit availability. */
export class ChatComposerController {
  private refs: ChatComposerRefs | null = null;
  private mcpButton: McpButton | null = null;

  constructor(private readonly options: ChatComposerControllerOptions) {}

  render(containerEl: HTMLElement, sessionId: string): void {
    const draft = this.options.getDraft();
    this.mcpButton = null;
    this.refs = renderChatComposer(containerEl, {
      settings: this.options.getSettings(),
      availableModels: this.options.getAvailableModels(),
      availableIndexes: this.options.getAvailableIndexes(),
      contextFilePaths: this.options.getContextFilePaths(),
      researchMode: this.options.getResearchMode(),
      getResearchDepth: () => composerDepth(this.options.getSettings(), this.options.getResearch()),
      onUpdateResearchDepth: (preset) => this.options.onUpdateResearchDepth(sessionId, preset),
      getThinkingLevel: () => this.options.getSettings().thinkingLevel ?? DEFAULT_RESEARCH_PRESET,
      onUpdateThinkingLevel: (level) => this.options.onUpdateThinkingLevel(sessionId, level),
      t: this.options.t,
      onSubmit: this.options.onSubmit,
      onStop: this.options.onStop,
      onQuestionInput: () => {
        this.options.onDraftChange(this.getQuestionInput());
        this.updateSubmitAvailability();
      },
      onOpenContextPicker: this.options.onOpenContextPicker,
      onUpdateModel: this.options.onUpdateModel,
      onUpdateIndex: this.options.onUpdateIndex,
      onUpdateContextMode: this.options.onUpdateContextMode,
      onUpdateSearchMode: (mode) => {
        this.options.onUpdateSearchMode(mode);
        this.updateSubmitAvailability();
      },
      onUpdateResearchMode: this.options.onUpdateResearchMode,
      onOpenSubAgents: () => this.options.onOpenSubAgents(),
    });
    this.refs.textareaEl.value = draft;
    this.renderAttachedContext();
    this.mcpButton = createMcpButton(containerEl.ownerDocument, this.options.t, () =>
      this.options.onOpenMcp(),
    );
    this.setFormRunning(this.options.isRunning());
    this.updateMcpButton();
    this.updateSubAgentsButton();
  }

  /** Shows the agents button right after the research-mode selector once the chat has runs, or removes it from the DOM. */
  updateSubAgentsButton(): void {
    const refs = this.refs;
    if (!refs) return;
    const buttonEl = refs.subAgentsButtonEl;
    if (this.isLocked() || !this.options.hasSubAgentRuns()) {
      buttonEl.remove();
      return;
    }
    refs.updateSubAgentCount(this.options.getActiveSubAgentCount());
    const mcpButtonEl = this.mcpButton?.buttonEl;
    const anchor =
      mcpButtonEl && mcpButtonEl.parentElement === refs.contextIndicatorEl.parentElement
        ? mcpButtonEl
        : refs.contextIndicatorEl;
    if (buttonEl.nextElementSibling !== anchor) anchor.before(buttonEl);
  }

  /** Shows the MCP button right before the context indicator while the chat offers MCP servers, or removes it from the DOM. */
  updateMcpButton(): void {
    const refs = this.refs;
    const button = this.mcpButton;
    if (!refs || !button) return;
    const state = this.options.getMcpButtonState();
    if (!state) {
      button.buttonEl.remove();
      return;
    }
    button.update(state);
    if (button.buttonEl.nextElementSibling !== refs.contextIndicatorEl) {
      refs.contextIndicatorEl.before(button.buttonEl);
    }
  }

  /** Focuses the MCP button when it is shown and reports whether it did. */
  focusMcpButton(): boolean {
    const buttonEl = this.mcpButton?.buttonEl;
    if (!buttonEl?.isConnected) return false;
    buttonEl.focus();
    return true;
  }

  /** Focuses the agents button when it is shown and reports whether it did. */
  focusSubAgentsButton(): boolean {
    const buttonEl = this.refs?.subAgentsButtonEl;
    if (!buttonEl?.isConnected) return false;
    buttonEl.focus();
    return true;
  }

  getQuestionInput(): string {
    return this.refs?.textareaEl.value ?? "";
  }

  /** Re-measures the question field once the view has a real size. */
  resizeQuestionInput(): void {
    this.refs?.resizeQuestionInput();
  }

  clearQuestionInput(): void {
    if (!this.refs) {
      return;
    }

    this.refs.textareaEl.value = "";
    this.refs.textareaEl.dispatchEvent(new Event("input"));
  }

  setQuestionInput(question: string): void {
    if (!this.refs) {
      return;
    }

    this.refs.textareaEl.value = question;
    this.refs.textareaEl.dispatchEvent(new Event("input"));
    this.refs.textareaEl.focus();
  }

  focusQuestionInput(): void {
    this.refs?.textareaEl.focus();
  }

  getModel(): string {
    return this.refs?.controls.getModel() ?? "";
  }

  setModel(model: string): void {
    this.refs?.controls.setModel(model);
  }

  getSearchMode(): ResearchSearchMode {
    return this.refs?.controls.getSearchMode() ?? "indexOnly";
  }

  setSearchMode(mode: ResearchSearchMode): void {
    this.refs?.controls.setSearchMode(mode);
    this.updateSubmitAvailability();
  }

  getContextMode(): ContextMode {
    return this.refs?.controls.getContextMode() ?? "include";
  }

  getIndexProfileId(): string {
    return this.refs?.controls.getIndexProfileId() ?? "";
  }

  setIndexProfileId(indexProfileId: string): void {
    this.refs?.controls.setIndexProfileId(indexProfileId);
  }

  /** Updates the displayed depth after an active research changes. */
  syncResearchDepth(): void {
    this.refs?.controls.syncResearchDepth();
  }

  setProgressStatus(message: string | null): void {
    this.refs?.progressStatusEl.setText(message ?? "");
  }

  setFormRunning(running: boolean): void {
    const refs = this.refs;
    if (!refs) {
      return;
    }

    refs.submitButtonEl.disabled = false;
    refs.submitButtonEl.dataset.mode = running ? "stop" : "ask";
    refs.submitButtonEl.empty();
    setIcon(refs.submitButtonEl, running ? "square" : "arrow-up");
    const disabled = running || this.isLocked();
    refs.textareaEl.disabled = disabled;
    refs.controls.setDisabled(disabled);
    this.updateSubmitAvailability();
  }

  setStopping(): void {
    const submitButtonEl = this.refs?.submitButtonEl;
    if (!submitButtonEl) {
      return;
    }

    submitButtonEl.disabled = true;
    submitButtonEl.dataset.mode = "stop";
    submitButtonEl.empty();
    setIcon(submitButtonEl, "loader");
  }

  renderAttachedContext(activeFilePath?: string | null): void {
    const refs = this.refs;
    if (!refs) {
      return;
    }

    const activeFilePathForDisplay = this.activeFilePathForDisplay(activeFilePath);
    const explicitlyAttachedPaths = this.isLocked() ? [] : this.options.getAttachedContextPaths();
    const paths = [...explicitlyAttachedPaths];
    if (activeFilePathForDisplay && !paths.includes(activeFilePathForDisplay)) {
      paths.push(activeFilePathForDisplay);
    }
    const activeFileIsExplicitlyAttached =
      activeFilePathForDisplay !== undefined &&
      explicitlyAttachedPaths.includes(activeFilePathForDisplay);
    renderAttachedContext(
      refs.attachedContextEl,
      paths,
      this.options.onRemoveContextPath,
      this.options.t,
      activeFileIsExplicitlyAttached ? undefined : activeFilePathForDisplay,
    );
    refs.controls.setAttachmentsPresent(paths.length > 0);
  }

  private isLocked(): boolean {
    return this.options.isLocked?.() === true;
  }

  private activeFilePathForDisplay(activeFilePath?: string | null): string | undefined {
    if (this.isLocked() || !this.options.shouldIncludeActiveFileContext()) {
      return undefined;
    }

    const candidate =
      activeFilePath === undefined ? this.options.getActiveFilePath() : activeFilePath;
    return candidate && isSupportedContextDocumentPath(candidate) ? candidate : undefined;
  }

  updateSubmitAvailability(): void {
    const refs = this.refs;
    if (!refs) {
      return;
    }

    this.updateContextWindowIndicator();

    if (this.options.isRunning()) {
      this.setSubmitButtonAvailability(this.options.t("chat.composer.submit.stop"), false, "stop");
      return;
    }

    const unavailableMessage = this.options.getSearchUnavailableMessage();
    if (unavailableMessage !== null) {
      this.setSubmitButtonAvailability(unavailableMessage, true, "ask");
      return;
    }

    this.setSubmitButtonAvailability(this.options.t("chat.composer.submit.ask"), false, "ask");
  }

  private updateContextWindowIndicator(): void {
    const contextIndicatorEl = this.refs?.contextIndicatorEl;
    if (!contextIndicatorEl) {
      return;
    }

    const usage = this.options.getContextWindowUsage();
    if (!usage) {
      const unknown = this.options.t("chat.status.contextWindow.unknown");
      contextIndicatorEl.setCssProps({ "--attest-context-used": "0%" });
      contextIndicatorEl.setAttr("title", unknown);
      contextIndicatorEl.setAttr("aria-label", unknown);
      return;
    }

    const status = contextWindowStatus(usage.estimatedTokens, usage.limitTokens, this.options.t);
    contextIndicatorEl.setCssProps({ "--attest-context-used": `${status.usedPercent}%` });
    contextIndicatorEl.toggleClass("is-warning", status.isWarning);
    contextIndicatorEl.setAttr("title", status.title);
    contextIndicatorEl.setAttr("aria-label", status.ariaLabel);
  }

  private setSubmitButtonAvailability(
    message: string,
    disabled: boolean,
    mode: "ask" | "stop",
  ): void {
    const refs = this.refs;
    if (!refs) {
      return;
    }

    refs.submitButtonEl.disabled = disabled;
    refs.submitButtonEl.dataset.mode = mode;
    refs.submitButtonEl.setAttr("aria-label", message);
  }
}
