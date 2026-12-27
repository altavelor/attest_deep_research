import type { ChatAttachment } from "@core/chat/chatAttachment";
import { RetrievedChunk } from "@core/model/source";
import { ContextDiagnostics } from "@core/diagnostics";
import { ClarificationReply, ResearchAnswer } from "@core/answer";
import { ResearchMode } from "@core/research/researchMode";
import type { ResearchArtifactReference } from "@core/research/deepResearch/types";

export interface ConversationCompactionSummary {
  userGoals: string[];
  decisions: string[];
  unresolvedQuestions: string[];
  citedSourcesAlreadyUsed: string[];
}

export interface ChatDisplayMessage {
  id?: string;
  role: "user" | "assistant";
  kind?: "message" | "compact-summary" | "notice";
  content: string;
  createdAt: string;

  contextPaths?: string[];
  attachments?: ChatAttachment[];
  modelName?: string;
  compacted?: boolean;
  compactSummary?: ConversationCompactionSummary;
  evidence?: RetrievedChunk[];
  answer?: ResearchAnswer;
  clarificationReply?: ClarificationReply;
  contextDiagnostics?: ContextDiagnostics;
  reasoning?: Array<{ id: string; content: string }>;
  reasoningOpen?: boolean;
  researchProgress?: AssistantResearchProgress;
  isFallback?: true;
  fallbackReason?: string;
  timelineSequence?: number;
  research?: ResearchArtifactReference;
  researchTurn?: true;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ReasoningSegment {
  id: string;
  kind: "text" | "summary";
  content: string;
}

export interface AssistantReasoningState {
  phase: "idle" | "streaming" | "complete" | "interrupted";
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  segments: ReasoningSegment[];
}

export interface ResearchProgressCheckpoint {
  id: string;
  round: number;
  content: string;
  status: "streaming" | "finalizing" | "complete" | "superseded" | "interrupted";

  bodyOffset?: number;
}

export type ChainItem =
  | { kind: "reasoning"; segmentId: string; content: string; timelineSequence?: number }
  | {
      kind: "checkpoint";
      id: string;
      round: number;
      content: string;
      status: "streaming" | "complete" | "superseded";
      timelineSequence?: number;
    }
  | {
      kind: "tool-call";
      id: string;
      name: string;
      label: string;
      status: "pending" | "complete" | "failed";
      startedAtMs?: number;
      durationMs?: number;
      resultSummary?: string;
      args?: Record<string, unknown>;
      fetchTargets?: string[];
      searchSources?: string[];
      resultJson?: string;

      phase?: string;
      badge?: { text: string; tooltip?: string };
      attempt?: { runId: string; round: number };
      untrusted?: true;
      payloadState?: "captured" | "disabled" | "evicted" | "truncated";
      timelineSequence?: number;

      children?: ChainItem[];
    };

export interface AssistantResearchProgress {
  phase: "idle" | "streaming" | "complete" | "interrupted";
  mode?: ResearchMode;
  disclosure: "auto" | "user-open" | "user-closed";
  view: "expanded" | "compact";
  reasoning: AssistantReasoningState;
  checkpoints: ResearchProgressCheckpoint[];
  chain: ChainItem[];
}
