import type { Translate } from "@adapters/i18n";
import type { ResearchExportController } from "./researchExportController";
import type { PlanViewState } from "./researchPlanViewState";
import type {
  ResearchActivity,
  ResearchPlanMode,
  ResearchSectionView,
  ResearchTurnInput,
} from "@core/research/deepResearch";
import type { ResearchPlanEditRequest, ResearchPlanEditResult } from "@application/use-cases/chat";

export interface ResearchCardContext {
  view: ResearchSectionView;
  t: Translate;
  sentTurns: Set<string>;
  reviewExclusions: Map<string, Set<string>>;
  planViews?: Map<string, PlanViewState>;
  expandedBranches?: Set<string>;
  latestRevisions?: ReadonlyMap<string, number>;
  running?: boolean;
  activity?: ResearchActivity | null;
  now?(): number;
  planMode(researchId: string): ResearchPlanMode;
  onPlanMode(researchId: string, mode: ResearchPlanMode): void;
  onTurn(input: ResearchTurnInput, label: string): void;
  onEditPlan?(request: ResearchPlanEditRequest): Promise<ResearchPlanEditResult>;
  exports?: ResearchExportController;
  onOpenSubAgentSession?(sessionId: string): void;
}
