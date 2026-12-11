import type { Translate } from "@adapters/i18n";
import {
  branchProgressRows,
  researchStages,
  type BranchProgressStatus,
  type ResearchPlan,
  type ResearchStageStatus,
  type ResearchState,
} from "@core/research/deepResearch";
import type { PlanFinalStage } from "./researchPlanFlow";
import type { PlanMapStatus } from "./researchPlanMapStatus";

export interface PlanLiveStatus {
  branchStatus(branchId: string): PlanMapStatus;
  finalStatus(stage: PlanFinalStage): PlanMapStatus;
}

const STATUS_ICONS: Record<BranchProgressStatus, string> = {
  done: "check",
  partial: "check-circle",
  running: "loader",
  waiting: "circle",
  failed: "x",
  blocked: "x",
  skipped: "minus",
};

const STAGE_TONES: Record<ResearchStageStatus, BranchProgressStatus> = {
  done: "done",
  running: "running",
  pending: "waiting",
  skipped: "skipped",
};

/**
 * Reads the status of every plan branch and final stage of a running research for the plan graph.
 * A disabled branch has no progress row and is shown as disabled; a stage the research does not
 * have yet is shown as waiting. The report stage keeps running through the review, as the report is
 * not published before it ends.
 */
export function livePlanStatus(
  state: ResearchState,
  plan: ResearchPlan,
  t: Translate,
): PlanLiveStatus {
  const rows = new Map(
    branchProgressRows(plan, state.executions).map((row) => [row.branch.branchId, row.status]),
  );
  const stages = new Map(researchStages(state).map(({ stage, status }) => [stage, status]));
  return {
    branchStatus(branchId) {
      const tone = rows.get(branchId);
      if (tone) return toneStatus(tone, t);
      return { label: t("chat.deepResearch.stage.disabled"), icon: "minus", complete: false };
    },
    finalStatus(stage) {
      const reviewing = stage === "writing" && state.phase === "reviewing";
      const status = reviewing ? "running" : stages.get(stage);
      return toneStatus(status ? STAGE_TONES[status] : "waiting", t);
    },
  };
}

function toneStatus(tone: BranchProgressStatus, t: Translate): PlanMapStatus {
  return {
    label: t(`chat.deepResearch.progress.status.${tone}`),
    icon: STATUS_ICONS[tone],
    complete: tone === "done" || tone === "partial",
    tone,
  };
}
