import type { Translate } from "@adapters/i18n";
import type { ResearchExportController } from "./researchExportController";
import type { PlanViewState } from "./researchPlanViewState";
import type {
  ResearchActivity,
  ResearchPlanMode,
  ResearchPreset,
  ResearchSectionView,
  ResearchTurnInput,
} from "@core/research/deepResearch";
import type { ResearchPlanEditRequest, ResearchPlanEditResult } from "@application/use-cases/chat";

export interface RegeneratePlanRequest {
  researchId: string;
  planRevision: number;
  kind: "plan" | "stale-plan";
  send(instruction: string | null, preset: ResearchPreset): void;
}

export interface RewriteReportRequest {
  researchId: string;
  send(instruction: string | null): void;
}

export type SentPlanDecision = "approve" | "regenerate" | "cancel";

export interface ResearchCardContext {
  view: ResearchSectionView;
  t: Translate;
  sentTurns: Set<string>;
  sentDecisions?: Map<string, SentPlanDecision>;
  reviewExclusions: Map<string, Set<string>>;
  planViews?: Map<string, PlanViewState>;
  expandedBranches?: Set<string>;
  latestRevisions?: ReadonlyMap<string, number>;
  running?: boolean;
  showBranchScope?: boolean;
  activity?: ResearchActivity | null;
  now?(): number;
  planMode(researchId: string): ResearchPlanMode;
  onPlanMode(researchId: string, mode: ResearchPlanMode): void;
  onTurn(input: ResearchTurnInput, label: string): void;
  onRegeneratePlan?: (request: RegeneratePlanRequest) => void;
  onRewriteReport?(request: RewriteReportRequest): void;
  onEditPlan?: (request: ResearchPlanEditRequest) => Promise<ResearchPlanEditResult>;
  exports?: ResearchExportController;
  onOpenSubAgentSession?: (sessionId: string) => void;
}
