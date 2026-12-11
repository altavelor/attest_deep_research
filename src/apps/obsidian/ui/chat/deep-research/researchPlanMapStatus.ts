import type { BranchProgressStatus } from "@core/research/deepResearch";

export interface PlanMapStatus {
  label: string;
  icon: string;
  complete: boolean;
  tone?: BranchProgressStatus;
}
