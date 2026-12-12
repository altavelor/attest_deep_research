export type ResearchSourceScope = "indexOnly" | "webOnly" | "indexAndWeb";

export interface ResearchBranch {
  branchId: string;
  title: string;
  task: string;
  expectedOutput: string;
  priority: "required" | "optional";
  enabled: boolean;
  objectives: readonly string[];
  sourceScope: ResearchSourceScope;
  dependsOn: readonly string[];
  handoffFrom?: readonly string[];
  origin?: "review";
  reviewRound?: number;
}
