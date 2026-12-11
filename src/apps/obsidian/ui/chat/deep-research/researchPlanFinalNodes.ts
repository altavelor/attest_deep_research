import type { Translate } from "@adapters/i18n";
import type { PlanFinalStage, PlanFlow } from "./researchPlanFlow";

export const FINAL_NODE_IDS = {
  hypotheses: ":hypotheses",
  writing: ":writing",
} as const;

export type ReviewNodeId = `:review-${number}`;
export type FinalNodeId = (typeof FINAL_NODE_IDS)[keyof typeof FINAL_NODE_IDS] | ReviewNodeId;

export interface FinalNode {
  id: FinalNodeId;
  stage: PlanFinalStage;
  round?: number;
}

/** Names the graph node of one review round. */
export function reviewNodeId(round: number): ReviewNodeId {
  return `:review-${round}`;
}

/** Lists the final nodes in reading order: the hypothesis check, the report, then each review round. */
export function finalNodes(
  flow: Pick<PlanFlow, "hypothesisCycles" | "reviewRounds">,
): readonly FinalNode[] {
  const reviews = Array.from({ length: flow.reviewRounds ?? 0 }, (_, index): FinalNode => {
    const round = index + 1;
    return { id: reviewNodeId(round), stage: "review", round };
  });
  return [
    ...(flow.hypothesisCycles === null
      ? []
      : [{ id: FINAL_NODE_IDS.hypotheses, stage: "hypotheses" as const }]),
    { id: FINAL_NODE_IDS.writing, stage: "writing" },
    ...reviews,
  ];
}

/** Finds the final node a stored selection names, or null when the plan does not draw it any more. */
export function finalNodeOf(
  id: string,
  flow: Pick<PlanFlow, "hypothesisCycles" | "reviewRounds">,
): FinalNode | null {
  return finalNodes(flow).find((node) => node.id === id) ?? null;
}

/** Names a final node: the stage, or "Review {round}" for one review round. */
export function finalTitle(
  { stage, round }: Pick<FinalNode, "stage" | "round">,
  t: Translate,
): string {
  return stage === "review"
    ? t("chat.deepResearch.final.reviewRound", { round: round! })
    : t(`chat.deepResearch.final.${stage}`);
}
