import type { ResearchStatePort } from "@application/ports/researchState";
import {
  applyDecision,
  deepResearchRejected,
  fitResearchSection,
  isRevision,
  MAX_RESEARCH_SECTION_BYTES,
  nextResearchSection,
  validateResearchSection,
  type PlanBranchAddition,
  type PlanBranchEdit,
  type ResearchPreset,
  type ResearchSectionView,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ChatDisplayMessage } from "@core/conversation";
import { researchSectionView, type SavedChatSettings } from "@core/chat/savedChat";
import type { ChatSessionState } from "./chatSessionTypes";

export interface ChatResearchStateOptions {
  state: ChatSessionState;
  persist(): Promise<void>;
  persistLater(): void;
}

export interface ResearchPlanEditRequest {
  researchId: string;
  decisionId: string;
  expectedRevision: number;
  branches: readonly PlanBranchEdit[];
  added?: readonly PlanBranchAddition[];
  removed?: readonly string[];
  order?: readonly (string | number)[];
  knownOmissions?: readonly string[];
}

/**
 * The research state port of one chat: it reads the Deep Research section of the live session
 * and commits a next state as a barrier save through the chat's single writer. A commit checks
 * the expected revision, validates the section and its size, and leaves the session unchanged
 * when the save fails.
 */
export class ChatResearchState implements ResearchStatePort {
  private depthBinding: SavedChatSettings["researchDepthBinding"];

  /** Stages the depth binding to be saved with the first commit of this research. */
  bindDepth(researchId: string, preset: ResearchPreset): void {
    this.depthBinding = { researchId, preset };
  }

  constructor(private readonly options: ChatResearchStateOptions) {}

  read(): ResearchSectionView {
    return researchSectionView(this.options.state.deepResearch);
  }

  commit(next: ResearchState, expectedRevision: number | null): Promise<void> {
    return this.commitWith(next, expectedRevision, this.options.state.messages);
  }

  /**
   * Commits a manual edit of the pending plan as a new plan revision without a chat turn. The edit
   * passes the same stale-decision and plan validation as an edit decision. The last published
   * plan reference advances to the new revision in the same save.
   */
  async editPlan(
    request: ResearchPlanEditRequest,
    context: { now: string; nextDecisionId: string },
  ): Promise<void> {
    const view = this.read();
    const current = view.status === "ready" ? view.active : null;
    const transition = current
      ? applyDecision(
          current,
          {
            researchId: request.researchId,
            decisionId: request.decisionId,
            expectedRevision: request.expectedRevision,
            payload: {
              action: "edit",
              edit: {
                branches: request.branches,
                added: request.added ?? [],
                ...(request.removed ? { removed: request.removed } : {}),
                ...(request.order ? { order: request.order } : {}),
                ...(request.knownOmissions ? { knownOmissions: request.knownOmissions } : {}),
              },
            },
          },
          context,
        )
      : null;
    if (!current || !transition) {
      throw deepResearchRejected(
        "research-stale-decision",
        "This decision no longer matches the research; review the current plan.",
      );
    }
    if (!transition.ok) throw deepResearchRejected(transition.code, transition.message);
    await this.commitWith(
      transition.state,
      current.revision,
      advanceReference(this.options.state.messages, current, transition.state.revision),
    );
  }

  private async commitWith(
    next: ResearchState,
    expectedRevision: number | null,
    messages: ChatDisplayMessage[],
  ): Promise<void> {
    const binding =
      expectedRevision === null && this.depthBinding?.researchId === next.researchId
        ? this.depthBinding
        : undefined;
    if (expectedRevision === null) this.depthBinding = undefined;
    const view = this.read();
    if (view.status === "unreadable") {
      throw deepResearchRejected(
        "research-state-unreadable",
        `The saved research state of this chat is unreadable: ${view.reason}`,
      );
    }
    const current = view.active;
    if (
      (current?.revision ?? null) !== expectedRevision ||
      (current !== null && current.researchId !== next.researchId) ||
      next.revision !== (expectedRevision ?? 0) + 1
    ) {
      throw deepResearchRejected(
        "research-revision-conflict",
        "The research changed since it was read; review it again.",
      );
    }
    const previous = this.options.state.deepResearch;
    const section = fitResearchSection(
      nextResearchSection(previous?.status === "ready" ? previous.section : null, next),
    );
    if (!section) {
      throw deepResearchRejected(
        "research-section-too-large",
        `The research state is larger than ${MAX_RESEARCH_SECTION_BYTES / (1024 * 1024)} MB and was not saved.`,
      );
    }
    const validation = validateResearchSection(section);
    if (!validation.ok) throw deepResearchRejected("research-invalid-plan", validation.message);
    const state = this.options.state;
    const previousMessages = state.messages;
    const previousBinding = state.chatSettings.researchDepthBinding;
    if (binding) state.chatSettings = { ...state.chatSettings, researchDepthBinding: binding };
    this.options.state.deepResearch = { status: "ready", section };
    this.options.state.messages = messages;
    try {
      await this.options.persist();
    } catch (error) {
      this.options.state.deepResearch = previous;
      state.messages = previousMessages;
      if (binding && state.chatSettings.researchDepthBinding === binding) {
        const { researchDepthBinding: _failed, ...settings } = state.chatSettings;
        state.chatSettings = previousBinding
          ? { ...settings, researchDepthBinding: previousBinding }
          : settings;
      }
      this.options.persistLater();
      throw error;
    }
  }
}

function advanceReference(
  messages: ChatDisplayMessage[],
  state: ResearchState,
  revision: number,
): ChatDisplayMessage[] {
  let index = -1;
  let latestRevision = -1;
  for (const [at, { research }] of messages.entries()) {
    if (
      research?.artifact === "plan" &&
      research.researchId === state.researchId &&
      isRevision(research.revision) &&
      research.revision >= latestRevision &&
      research.revision <= state.revision
    ) {
      index = at;
      latestRevision = research.revision;
    }
  }
  if (index < 0) return messages;
  return messages.map((message, at) =>
    at === index && message.research
      ? { ...message, research: { ...message.research, revision } }
      : message,
  );
}
