import type { AssistantResearchProgress, ChainItem } from "./model";

type ToolStatus = Extract<ChainItem, { kind: "tool-call" }>["status"];

export type ToolDisplayStatus = ToolStatus | "stopped";

export function toolDisplayStatus(
  item: { status: ToolStatus },
  phase: AssistantResearchProgress["phase"],
): ToolDisplayStatus {
  return item.status === "pending" && phase === "interrupted" ? "stopped" : item.status;
}
